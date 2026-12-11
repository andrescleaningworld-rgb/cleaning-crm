// Ava's nightly check (app/api/cron/ava-nightly; owner preview and Run now in
// Settings -> Assistants). Server only. Needs migration 117 to pin anything;
// the preview (dry run) works without it and changes nothing.
//
// THE DATA CHECKS (active accounts only; numbers are the defaults the owner
// approved on Dec 11 2026):
//   complaints   2+ complaints in the last 7 days AND more than twice the
//                account's usual week (the 90 days before, per week).
//   no-visit     no counted visit for 30+ days (accounts that started under
//                30 days ago are left out).
//   supplies     3+ supply orders in the last 7 days AND more than twice the
//                account's usual week (the 90 days before).
//   sub-score    a sub's score is 1 point or more lower than 7 days ago
//                (scores are 0-10; saved here once a day, ava_sub_scores;
//                days under different score rules are never compared).
//   coi          a sub with active accounts whose insurance expires within 30
//                days or has expired. Skipped while the insurance reminder
//                already has a paper up for that sub ("coi:<sub id>:…").
//                Urgent: expired AND the sub has a current cleaning schedule.
//   mood         the customer's mood is getting worse (lib/ava/insights.ts:
//                4+ points lower than the 90 days before, and below 0 now).
//                Skipped while an "At risk" paper is up for the account.
//
// WHERE THE PAPERS GO (Pin Board, yellow notes labelled "Ava"):
//   - An account problem: the account's manager's square AND the owner's.
//     A sub problem: the squares of the managers of the sub's active
//     accounts AND the owner's.
//   - no-visit: always ONE paper per square listing every account, oldest
//     first ("ava:no-visit:<square>"), changed in place each night.
//   - Any other check with more than 5 for one square: ONE summary paper
//     ("ava:<check>:all:<square>"), changed in place. 5 or fewer: one paper
//     each ("ava:<check>:<id>:<square>:<day first found>").
//   - A paper someone marked Done stays down. A summary paper comes back up
//     only when an account (or sub) that was not on it then shows up.
//   - When a problem is no longer found, Ava's own paper for it comes down
//     ("Ava: no longer found"); an empty summary comes down ("Ava: all clear").
//   - Questions: ONE paper in the owner's square ("ava:questions:<square>"):
//     the week's guide gaps (questions the guide had no answer for) and
//     question patterns, and how many suggestions wait in Settings.

import { createHash } from "node:crypto";
import { getSql } from "@/lib/db";
import { avaTablesReady } from "@/lib/ava/ready";
import { claude, HELPER_MODEL } from "@/lib/claude/client";
import { COUNTED_VISIT } from "@/lib/pg/visit-counted";
import { listBoardManagers } from "@/lib/pg/board";
import { listSubInsurance } from "@/lib/pg/sub-insurance";
import { easternToday } from "@/lib/subInsurance";
import { getSubcontractorPerformanceMap } from "@/lib/data/subs";
import { buildSubcontractorPerformanceKey } from "@/lib/subAccountMatching";
import { SCORE_FORMULA_VERSION } from "@/lib/pg/sub-score-alerts";
import { addDays } from "@/lib/cleanings";
import { accountInsights } from "@/lib/ava/insights";
import { startConversations } from "@/lib/ava/pushes";
import { suggestHabits } from "@/lib/ava/habits";
import { demoteAfterUndos } from "@/lib/ava/trust";

export const LIMITS = {
  complaintsMin: 2,
  complaintsTimesUsual: 2,
  noVisitDays: 30,
  suppliesMin: 3,
  suppliesTimesUsual: 2,
  subScoreDrop: 1,
  coiDays: 30,
  /** More than this many for one square: one summary paper. */
  summaryOver: 5,
};

export type CheckKey = "complaints" | "no-visit" | "supplies" | "sub-score" | "coi" | "mood";

/** label: the paper's small label; problem: one record's paper; one / many: a list's title after its count. */
const CHECK_WORDS: Record<CheckKey, { label: string; problem: string; one: string; many: string }> = {
  complaints: { label: "Complaints", problem: "complaints above normal", one: "account with complaints above normal", many: "accounts with complaints above normal" },
  "no-visit": { label: "No visit", problem: "no visit in 30+ days", one: "account with no visit in 30+ days", many: "accounts with no visit in 30+ days" },
  supplies: { label: "Supplies", problem: "unusual supply orders", one: "account with unusual supply orders", many: "accounts with unusual supply orders" },
  "sub-score": { label: "Sub score", problem: "sub score dropped", one: "sub whose score dropped", many: "subs whose score dropped" },
  coi: { label: "Insurance", problem: "sub insurance expiring", one: "sub with insurance expiring or expired", many: "subs with insurance expiring or expired" },
  mood: { label: "Customer mood", problem: "customer mood getting worse", one: "account whose customer mood is getting worse", many: "accounts whose customer mood is getting worse" },
};

export type Finding = {
  check: CheckKey;
  subjectType: "account" | "sub";
  subjectId: string;
  subjectName: string;
  /** What is off and why, one sentence. */
  detail: string;
  /** Staff IDs of the managers it concerns. */
  managers: string[];
  urgent: boolean;
  /** Lower = more important (no-visit: more days first). */
  rank: number;
  /** For lists: the manager's name. */
  managerName: string;
};

export type PlannedPaper = {
  itemId: string;
  square: string;
  squareName: string;
  title: string;
  notes: string;
  href: string;
  /** For summaries: the ids on it (to know when a new one shows up). */
  ids: string[];
  /** One account's paper: the account (shows its name on the paper). */
  accountId: string;
  summary: boolean;
};

export type NightlyResult = {
  dryRun: boolean;
  ran: boolean;
  why?: string;
  counts: Record<CheckKey, number>;
  papers: PlannedPaper[];
  pinned: number;
  updated: number;
  reopened: number;
  takenDown: number;
  questions: { total: number; gaps: number } | null;
  /** After a real run: pushes Ava queued to start conversations (step 6), habit notes suggested (step 4). */
  pushes?: { queued: number; dropped: number; firstNight?: boolean };
  habits?: number;
  errors: string[];
};

const clip = (text: unknown, max: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const round1 = (value: number) => Math.round(value * 10) / 10;
const ownerSquareKey = (square: string) => square || "office";

/* ---------- who ---------- */

type AccountRow = { id: string; name: string; manager_staff_id: string; manager_name: string; sub_id: string; start_date: string | null };

async function activeAccounts(): Promise<AccountRow[]> {
  return (await getSql()`
    SELECT a.id, COALESCE(NULLIF(btrim(a.account_name), ''), 'Account ' || a.id) AS name, COALESCE(m.staff_id, '') AS manager_staff_id, COALESCE(m.name, '') AS manager_name,
           COALESCE(a.subcontractor_id, '') AS sub_id, a.start_date::text AS start_date
    FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id
    WHERE a.status_key = 'active' AND NOT a.is_test AND (to_jsonb(a)->>'deleted_at') IS NULL
  `) as AccountRow[];
}

export async function ownerSquares(): Promise<string[]> {
  const rows = (await getSql()`
    SELECT DISTINCT btrim(staff_id) AS staff_id FROM manager_accounts WHERE role = 'owner' AND staff_id IS NOT NULL AND btrim(staff_id) <> ''
  `) as { staff_id: string }[];
  // No owner with a Staff ID: the Office square.
  return rows.length ? rows.map((row) => row.staff_id) : [""];
}

/* ---------- the checks ---------- */

async function checkComplaints(accounts: AccountRow[], today: string): Promise<Finding[]> {
  const rows = (await getSql()`
    SELECT account_ref AS id,
      count(*) FILTER (WHERE d > ${today}::date - 7)::int AS week,
      count(*) FILTER (WHERE d <= ${today}::date - 7)::int AS before
    FROM (
      SELECT account_ref, status, COALESCE(complaint_date, (created_at AT TIME ZONE 'America/New_York')::date) AS d FROM complaints WHERE account_ref IS NOT NULL
    ) c
    WHERE d > ${today}::date - 97 AND d <= ${today}::date AND NOT (status ILIKE 'merged%')
    GROUP BY account_ref
  `) as { id: string; week: number; before: number }[];
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const found: Finding[] = [];
  for (const row of rows) {
    const account = byId.get(row.id);
    if (!account) continue;
    const usual = row.before / (90 / 7);
    if (row.week < LIMITS.complaintsMin || row.week <= LIMITS.complaintsTimesUsual * usual) continue;
    const usualWords = usual < 0.05 ? "it usually has none" : `it usually has about ${round1(usual)} a week`;
    found.push({
      check: "complaints",
      subjectType: "account",
      subjectId: account.id,
      subjectName: account.name,
      detail: `${plural(row.week, "complaint", "complaints")} in the last 7 days; ${usualWords}.`,
      managers: account.manager_staff_id ? [account.manager_staff_id] : [],
      urgent: false,
      rank: -row.week,
      managerName: account.manager_name,
    });
  }
  return found;
}

async function checkNoVisit(accounts: AccountRow[], today: string): Promise<Finding[]> {
  const rows = (await getSql().query(
    `SELECT v.account_ref AS id, max(v.visit_date)::text AS last FROM visits v
     WHERE v.account_ref IS NOT NULL AND v.visit_date IS NOT NULL AND ${COUNTED_VISIT("v")}
     GROUP BY v.account_ref`
  )) as { id: string; last: string }[];
  const last = new Map(rows.map((row) => [row.id, row.last]));
  const days = (from: string) => Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${from.slice(0, 10)}T12:00:00Z`)) / 86_400_000);
  const found: Finding[] = [];
  for (const account of accounts) {
    // Started under 30 days ago: too new to be overdue.
    if (account.start_date && days(account.start_date) < LIMITS.noVisitDays) continue;
    const lastVisit = last.get(account.id);
    const since = lastVisit ? days(lastVisit) : null;
    if (since !== null && since < LIMITS.noVisitDays) continue;
    found.push({
      check: "no-visit",
      subjectType: "account",
      subjectId: account.id,
      subjectName: account.name,
      detail: since === null ? "No visit on record." : `Last visit ${since} days ago (${lastVisit}).`,
      managers: account.manager_staff_id ? [account.manager_staff_id] : [],
      urgent: false,
      // Oldest first; never visited before everything else.
      rank: since === null ? -100_000 : -since,
      managerName: account.manager_name,
    });
  }
  return found;
}

async function checkSupplies(accounts: AccountRow[], today: string): Promise<Finding[]> {
  const rows = (await getSql()`
    SELECT account_ref AS id,
      count(DISTINCT o) FILTER (WHERE d > ${today}::date - 7)::int AS week,
      count(DISTINCT o) FILTER (WHERE d <= ${today}::date - 7)::int AS before
    FROM (
      SELECT account_ref, COALESCE(NULLIF(order_group_id, ''), NULLIF(order_id, ''), id::text) AS o,
             (created_at AT TIME ZONE 'America/New_York')::date AS d
      FROM sub_supply_orders
      WHERE account_ref IS NOT NULL AND (to_jsonb(sub_supply_orders)->>'deleted_at') IS NULL
        AND lower(btrim(status)) NOT IN ('denied', 'cancelled', 'canceled')
    ) s
    WHERE d > ${today}::date - 97 AND d <= ${today}::date
    GROUP BY account_ref
  `) as { id: string; week: number; before: number }[];
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const found: Finding[] = [];
  for (const row of rows) {
    const account = byId.get(row.id);
    if (!account) continue;
    const usual = row.before / (90 / 7);
    if (row.week < LIMITS.suppliesMin || row.week <= LIMITS.suppliesTimesUsual * usual) continue;
    const usualWords = usual < 0.05 ? "it usually orders none" : `it usually orders about ${round1(usual)} a week`;
    found.push({
      check: "supplies",
      subjectType: "account",
      subjectId: account.id,
      subjectName: account.name,
      detail: `${plural(row.week, "supply order", "supply orders")} in the last 7 days; ${usualWords}.`,
      managers: account.manager_staff_id ? [account.manager_staff_id] : [],
      urgent: false,
      rank: -row.week,
      managerName: account.manager_name,
    });
  }
  return found;
}

type SubRow = { id: string; company_name: string; contact_name: string; status: string };

function subManagers(accounts: AccountRow[], subId: string): { ids: string[]; names: string } {
  const mine = accounts.filter((account) => account.sub_id === subId);
  const ids = [...new Set(mine.map((account) => account.manager_staff_id).filter(Boolean))];
  const names = [...new Set(mine.map((account) => account.manager_name).filter(Boolean))].join(", ");
  return { ids, names };
}

/** Saves today's sub scores (not in a dry run) and finds the drops. */
async function checkSubScores(accounts: AccountRow[], today: string, dryRun: boolean, tables: boolean): Promise<Finding[]> {
  // No history table yet (before migration 117): nothing to compare with.
  if (!tables) return [];
  const sql = getSql();
  const [performance, subs] = await Promise.all([
    getSubcontractorPerformanceMap(),
    sql`SELECT id, COALESCE(company_name, '') AS company_name, COALESCE(contact_name, '') AS contact_name, COALESCE(status, '') AS status FROM subcontractors` as unknown as Promise<SubRow[]>,
  ]);
  const withAccounts = new Set(accounts.map((account) => account.sub_id).filter(Boolean));
  const now = new Map<string, { name: string; score: number }>();
  for (const sub of subs) {
    if (!withAccounts.has(sub.id) || /^inactive/i.test(sub.status.trim())) continue;
    const found = performance.get(buildSubcontractorPerformanceKey(sub.company_name, sub.contact_name));
    if (!found || found.excluded || found.accountsAssigned === 0) continue;
    now.set(sub.id, { name: sub.company_name.trim() || sub.contact_name.trim() || sub.id, score: round1(found.score) });
  }
  if (!dryRun) {
    for (const [subId, { score }] of now) {
      await sql`
        INSERT INTO ava_sub_scores (day, sub_id, score, formula_version) VALUES (${today}, ${subId}, ${score}, ${SCORE_FORMULA_VERSION})
        ON CONFLICT (day, sub_id) DO UPDATE SET score = EXCLUDED.score, formula_version = EXCLUDED.formula_version
      `;
    }
  }
  // The score about 7 days ago (6 to 8), under the same rules.
  const before = (await sql`
    SELECT DISTINCT ON (sub_id) sub_id, score::float AS score, day::text AS day FROM ava_sub_scores
    WHERE day BETWEEN ${addDays(today, -8)}::date AND ${addDays(today, -6)}::date AND formula_version = ${SCORE_FORMULA_VERSION}
    ORDER BY sub_id, abs(day - ${addDays(today, -7)}::date), day
  `) as { sub_id: string; score: number; day: string }[];
  const found: Finding[] = [];
  for (const row of before) {
    const current = now.get(row.sub_id);
    if (!current) continue;
    const drop = round1(row.score - current.score);
    if (drop < LIMITS.subScoreDrop) continue;
    const managers = subManagers(accounts, row.sub_id);
    found.push({
      check: "sub-score",
      subjectType: "sub",
      subjectId: row.sub_id,
      subjectName: current.name,
      detail: `Sub score ${current.score} today, down ${drop} from ${row.score} a week ago.`,
      managers: managers.ids,
      urgent: false,
      rank: -drop,
      managerName: managers.names,
    });
  }
  return found;
}

async function checkCoi(accounts: AccountRow[], today: string): Promise<Finding[]> {
  const sql = getSql();
  const [insurance, openPapers, schedules] = await Promise.all([
    listSubInsurance(today),
    sql`SELECT item_id FROM handoff_items WHERE kind = 'note' AND left(item_id, 4) IN ('coi:', 'coi-') AND board_pinned_at IS NOT NULL AND board_done_at IS NULL` as unknown as Promise<{ item_id: string }[]>,
    sql`SELECT DISTINCT subcontractor_id AS id FROM sub_schedules WHERE subcontractor_id IS NOT NULL AND (effective_end IS NULL OR effective_end >= ${today}::date)` as unknown as Promise<{ id: string }[]>,
  ]);
  const withAccounts = new Set(accounts.map((account) => account.sub_id).filter(Boolean));
  const scheduled = new Set(schedules.map((row) => row.id));
  const pinned = (subId: string) => openPapers.some((paper) => paper.item_id.startsWith(`coi:${subId}:`) || paper.item_id.includes(`-${subId}-`));
  const found: Finding[] = [];
  for (const sub of insurance) {
    if (!withAccounts.has(sub.subId) || sub.daysLeft === null || sub.daysLeft > LIMITS.coiDays) continue;
    // The insurance reminder already has a paper up for this sub.
    if (pinned(sub.subId)) continue;
    const expired = sub.daysLeft < 0;
    const managers = subManagers(accounts, sub.subId);
    found.push({
      check: "coi",
      subjectType: "sub",
      subjectId: sub.subId,
      subjectName: sub.name,
      detail: expired ? `Insurance expired ${sub.expiresOn} (${-sub.daysLeft} days ago).` : `Insurance expires ${sub.expiresOn} (in ${plural(sub.daysLeft, "day", "days")}).`,
      managers: managers.ids,
      urgent: expired && scheduled.has(sub.subId),
      rank: sub.daysLeft,
      managerName: managers.names,
    });
  }
  return found;
}

async function checkMood(accounts: AccountRow[]): Promise<Finding[]> {
  const [insights, riskPapers] = await Promise.all([
    accountInsights([], { withMoney: false }),
    getSql()`SELECT item_id FROM handoff_items WHERE kind = 'note' AND left(item_id, 5) = 'risk:' AND board_pinned_at IS NOT NULL AND board_done_at IS NULL` as unknown as Promise<{ item_id: string }[]>,
  ]);
  const atRisk = new Set(riskPapers.map((paper) => paper.item_id.split(":")[1]));
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const found: Finding[] = [];
  for (const x of insights.values()) {
    const account = byId.get(x.accountId);
    if (!account || !x.mood.worsening || atRisk.has(x.accountId)) continue;
    found.push({
      check: "mood",
      subjectType: "account",
      subjectId: account.id,
      subjectName: account.name,
      detail: `Mood ${x.mood.label} (${x.mood.before} → ${x.mood.score}). ${x.mood.why}`,
      managers: account.manager_staff_id ? [account.manager_staff_id] : [],
      urgent: false,
      rank: x.mood.score - x.mood.before,
      managerName: account.manager_name,
    });
  }
  return found;
}

/* ---------- papers ---------- */

function hrefOf(finding: Finding): string {
  return finding.subjectType === "account" ? `/accounts/${encodeURIComponent(finding.subjectId)}` : `/subcontractors/${encodeURIComponent(finding.subjectId)}`;
}

/** "Name: why; Name: why; … +3 more", within the paper's 600 letters. */
function listNotes(findings: Finding[], withManager: boolean): string {
  const lines: string[] = [];
  let used = 0;
  for (let i = 0; i < findings.length; i++) {
    const f = findings[i];
    const line = `${f.subjectName}${withManager && f.managerName ? ` (${f.managerName})` : ""}: ${f.detail.replace(/\.$/, "")}`;
    const rest = findings.length - i - 1;
    const tail = rest > 0 ? ` … +${rest} more` : "";
    if (used + line.length + 2 + tail.length > 590) {
      lines.push(`+${findings.length - i} more`);
      break;
    }
    lines.push(line);
    used += line.length + 2;
  }
  return lines.join("; ");
}

/**
 * The no-visit list: accounts visited before, oldest visit first, then the
 * ones with no visit on record as a short tail (names only), so the overdue
 * ones are never pushed off the paper.
 */
function noVisitNotes(findings: Finding[], withManager: boolean): string {
  const visited = findings.filter((f) => f.rank > -100_000);
  const never = findings.filter((f) => f.rank <= -100_000);
  const head = visited.length ? listNotes(visited, withManager) : "";
  if (never.length === 0) return head;
  const room = 590 - head.length - 30;
  const names: string[] = [];
  let used = 0;
  for (const f of never) {
    const name = `${f.subjectName}${withManager && f.managerName ? ` (${f.managerName})` : ""}`;
    if (used + name.length + 2 > room) break;
    names.push(name);
    used += name.length + 2;
  }
  const more = never.length - names.length;
  const tail = `No visit on record (${never.length}): ${names.join(", ")}${more > 0 ? ` +${more} more` : ""}.`;
  return head ? `${head} ${tail}` : tail;
}

function planPapers(findings: Finding[], owners: string[], managerNames: Map<string, string>, today: string, firstFound: Map<string, string>): PlannedPaper[] {
  const boardSquares = new Set(managerNames.keys());
  const bySquare = new Map<string, Finding[]>();
  for (const finding of findings) {
    const squares = new Set<string>(owners);
    for (const staffId of finding.managers) if (boardSquares.has(staffId)) squares.add(staffId);
    for (const square of squares) bySquare.set(square, [...(bySquare.get(square) ?? []), finding]);
  }
  const papers: PlannedPaper[] = [];
  for (const [square, list] of bySquare) {
    const isOwner = owners.includes(square);
    const squareName = managerNames.get(square) ?? (square ? square : "Office");
    for (const check of Object.keys(CHECK_WORDS) as CheckKey[]) {
      const these = list.filter((f) => f.check === check).sort((a, b) => a.rank - b.rank || a.subjectName.localeCompare(b.subjectName));
      if (these.length === 0) continue;
      const words = CHECK_WORDS[check];
      if (check === "no-visit" || these.length > LIMITS.summaryOver) {
        papers.push({
          itemId: `ava:${check}:${check === "no-visit" ? "" : "all:"}${ownerSquareKey(square)}`,
          square,
          squareName,
          title: `Ava: ${plural(these.length, words.one, words.many)}${isOwner ? " (all managers)" : ""}`,
          notes: check === "no-visit" ? noVisitNotes(these, isOwner) : listNotes(these, isOwner),
          href: these[0].subjectType === "account" ? "/accounts" : "/sub-center",
          ids: these.map((f) => f.subjectId).sort(),
          accountId: "",
          summary: true,
        });
        continue;
      }
      for (const f of these) {
        const day = (firstFound.get(`${f.check}|${f.subjectId}`) ?? today).replace(/-/g, "");
        papers.push({
          itemId: `ava:${check}:${f.subjectId}:${ownerSquareKey(square)}:${day}`,
          square,
          squareName,
          title: `Ava: ${f.subjectName}: ${words.problem}${f.urgent ? " (urgent)" : ""}`,
          notes: `${f.detail}${isOwner && f.managerName ? ` Manager: ${f.managerName}.` : ""}`,
          href: hrefOf(f),
          ids: [f.subjectId],
          accountId: f.subjectType === "account" ? f.subjectId : "",
          summary: false,
        });
      }
    }
  }
  return papers;
}

type PaperRow = { item_id: string; done: boolean; ids: string; key: string };

async function writePaper(paper: PlannedPaper, label: string, key = ""): Promise<"pinned" | "updated" | "reopened" | "same"> {
  const sql = getSql();
  const data = { label, notes: paper.notes.slice(0, 600), href: paper.href, recordType: "reminder", box: "", ids: paper.ids.join(","), key };
  const existing = (await sql`
    SELECT item_id, board_done_at IS NOT NULL AS done, COALESCE(data->>'ids', '') AS ids, COALESCE(data->>'key', '') AS key
    FROM handoff_items WHERE kind = 'note' AND item_id = ${paper.itemId}
  `) as PaperRow[];
  if (existing.length === 0) {
    await sql`
      INSERT INTO handoff_items (kind, item_id, title, account_id, account_name, manager, step, data, created_by, board_pinned_at, board_square)
      VALUES ('note', ${paper.itemId}, ${paper.title.slice(0, 300)}, ${paper.accountId}, '', '', 'pinned', ${JSON.stringify(data)}::jsonb, 'Ava', now(), ${paper.square})
      ON CONFLICT (kind, item_id) DO NOTHING
    `;
    return "pinned";
  }
  if (!paper.summary) return "same";
  const row = existing[0];
  if (row.done) {
    // Marked Done: back up only when something new is on it.
    const before = new Set(row.ids.split(",").filter(Boolean));
    const somethingNew = key ? key !== row.key : paper.ids.some((id) => !before.has(id));
    if (!somethingNew) return "same";
    await sql`
      UPDATE handoff_items SET title = ${paper.title.slice(0, 300)}, data = data || ${JSON.stringify(data)}::jsonb,
        board_done_at = NULL, board_done_by = '', board_pinned_at = now()
      WHERE kind = 'note' AND item_id = ${paper.itemId}
    `;
    return "reopened";
  }
  await sql`UPDATE handoff_items SET title = ${paper.title.slice(0, 300)}, data = data || ${JSON.stringify(data)}::jsonb WHERE kind = 'note' AND item_id = ${paper.itemId}`;
  return "updated";
}

/**
 * Ava's papers that are up but no longer planned come down: only for checks
 * that ran tonight (a failed check never takes its papers down).
 */
async function takeDownStale(planned: Set<string>, ranChecks: Set<CheckKey>, stillFound: Set<string>): Promise<number> {
  const sql = getSql();
  const up = (await sql`
    SELECT item_id FROM handoff_items WHERE kind = 'note' AND left(item_id, 4) = 'ava:' AND item_id NOT LIKE 'ava:questions:%'
      AND board_pinned_at IS NOT NULL AND board_done_at IS NULL
  `) as { item_id: string }[];
  let down = 0;
  for (const { item_id } of up) {
    if (planned.has(item_id)) continue;
    const [, check, subject] = item_id.split(":");
    if (!ranChecks.has(check as CheckKey)) continue;
    const single = /:\d{8}$/.test(item_id);
    // A single paper whose problem is still found went onto a summary paper (more than 5 now).
    const why = !single ? "Ava: all clear" : stillFound.has(`${check}|${subject}`) ? "Ava: now on the summary paper" : "Ava: no longer found";
    await sql`UPDATE handoff_items SET board_done_at = now(), board_done_by = ${why} WHERE kind = 'note' AND item_id = ${item_id} AND board_done_at IS NULL`;
    down += 1;
  }
  return down;
}

/* ---------- findings (kept between nights) ---------- */

/** Saves tonight's findings; returns when each was first found (YYYY-MM-DD). */
async function saveFindings(findings: Finding[], ranChecks: Set<CheckKey>): Promise<Map<string, string>> {
  const sql = getSql();
  const first = new Map<string, string>();
  for (const f of findings) {
    const rows = (await sql`
      INSERT INTO ava_findings (check_key, subject_type, subject_id, subject_name, detail, manager_staff_ids, urgent)
      VALUES (${f.check}, ${f.subjectType}, ${f.subjectId}, ${f.subjectName}, ${f.detail}, ${f.managers}, ${f.urgent})
      ON CONFLICT (check_key, subject_type, subject_id) WHERE resolved_at IS NULL
      DO UPDATE SET subject_name = EXCLUDED.subject_name, detail = EXCLUDED.detail, manager_staff_ids = EXCLUDED.manager_staff_ids,
        urgent = EXCLUDED.urgent, last_found_at = now()
      RETURNING (first_found_at AT TIME ZONE 'America/New_York')::date::text AS day
    `) as { day: string }[];
    first.set(`${f.check}|${f.subjectId}`, rows[0]?.day ?? "");
  }
  // Open findings of the checks that ran, not found tonight, are over.
  const keys = findings.map((f) => `${f.check}|${f.subjectType}|${f.subjectId}`);
  await sql`
    UPDATE ava_findings SET resolved_at = now()
    WHERE resolved_at IS NULL AND check_key = ANY (${[...ranChecks]})
      AND NOT ((check_key || '|' || subject_type || '|' || subject_id) = ANY (${keys}))
  `;
  return first;
}

/* ---------- questions: guide gaps and patterns ---------- */

const PATTERN_SCHEMA = {
  type: "object",
  properties: {
    patterns: {
      type: "array",
      items: {
        type: "object",
        properties: { topic: { type: "string" }, count: { type: "integer" }, idea: { type: "string" } },
        required: ["topic", "count", "idea"],
        additionalProperties: false,
      },
    },
  },
  required: ["patterns"],
  additionalProperties: false,
} as const;

async function questionPaper(owners: string[], managerNames: Map<string, string>): Promise<{ papers: PlannedPaper[]; total: number; gaps: number; key: string }> {
  const sql = getSql();
  const [questions, pending] = await Promise.all([
    sql`SELECT asked, guide_missed, person_name FROM ava_questions WHERE asked_at > now() - interval '7 days' ORDER BY asked_at DESC LIMIT 300` as unknown as Promise<{ asked: string; guide_missed: boolean; person_name: string }[]>,
    sql`SELECT count(*)::int AS n FROM ava_suggestions WHERE status = 'pending'` as unknown as Promise<{ n: number }[]>,
  ]);
  const waiting = pending[0]?.n ?? 0;
  const gaps = [...new Set(questions.filter((q) => q.guide_missed).map((q) => clip(q.asked, 120)))];
  let patterns: { topic: string; count: number; idea: string }[] = [];
  const client = claude();
  if (client && questions.length >= 5) {
    try {
      const response = await client.messages.create({
        model: HELPER_MODEL,
        max_tokens: 800,
        system:
          "You read the questions staff of a cleaning company asked their CRM assistant, Ava, this week. Find up to 4 patterns: topics asked about again and again (3+ times). For each: the topic in a few words, how many questions, and one short idea for the owner (e.g. 'add this to the Help page', 'a report would answer it', 'train the team on …'). Only real repeats; an empty list is fine.",
        output_config: { format: { type: "json_schema", schema: PATTERN_SCHEMA } },
        messages: [{ role: "user", content: questions.map((q, i) => `${i + 1}. ${clip(q.asked, 200)}`).join("\n") }],
      });
      const text = response.content.find((block) => block.type === "text");
      const parsed = JSON.parse(text && text.type === "text" ? text.text : "{}") as { patterns?: { topic?: string; count?: number; idea?: string }[] };
      patterns = (parsed.patterns ?? [])
        .map((p) => ({ topic: clip(p.topic, 60), count: Math.max(0, Math.round(Number(p.count) || 0)), idea: clip(p.idea, 120) }))
        .filter((p) => p.topic && p.count >= 3)
        .slice(0, 4);
    } catch (error) {
      console.error("[ava] question patterns:", error instanceof Error ? error.message : error);
    }
  }
  if (gaps.length === 0 && patterns.length === 0 && waiting === 0) return { papers: [], total: questions.length, gaps: 0, key: "" };
  const parts: string[] = [];
  if (gaps.length) parts.push(`No answer in the guide: ${gaps.slice(0, 6).map((g) => `"${g}"`).join("; ")}${gaps.length > 6 ? ` +${gaps.length - 6} more` : ""}.`);
  if (patterns.length) parts.push(`Asked again and again: ${patterns.map((p) => `${p.topic} (${p.count}): ${p.idea}`).join("; ")}.`);
  if (waiting) parts.push(`${plural(waiting, "suggestion waits", "suggestions wait")} for you in Settings → Assistants.`);
  const title = `Ava: ${plural(questions.length, "question", "questions")} this week${gaps.length ? `, ${plural(gaps.length, "guide gap", "guide gaps")}` : ""}`;
  // The paper comes back up after Done only when a new gap or pattern shows up.
  const key = createHash("sha1").update(JSON.stringify([gaps.slice(0, 20).sort(), patterns.map((p) => p.topic.toLowerCase()).sort()])).digest("hex").slice(0, 16);
  const papers = owners.map((square) => ({
    itemId: `ava:questions:${ownerSquareKey(square)}`,
    square,
    squareName: managerNames.get(square) ?? (square || "Office"),
    title,
    notes: parts.join(" ").slice(0, 600),
    href: "/settings/assistants",
    ids: [],
    accountId: "",
    summary: true,
  }));
  return { papers, total: questions.length, gaps: gaps.length, key };
}

/* ---------- the run ---------- */

const RUN_LOCK_MINUTES = 20;

/** The whole night. dryRun: reads only, changes nothing, returns the papers it would put up. Never throws. */
export async function runNightly(options: { dryRun: boolean; by?: string }): Promise<NightlyResult> {
  const dryRun = options.dryRun;
  const counts: Record<CheckKey, number> = { complaints: 0, "no-visit": 0, supplies: 0, "sub-score": 0, coi: 0, mood: 0 };
  const result: NightlyResult = { dryRun, ran: false, counts, papers: [], pinned: 0, updated: 0, reopened: 0, takenDown: 0, questions: null, errors: [] };
  const tables = await avaTablesReady();
  if (!dryRun && !tables) return { ...result, why: "Ava's tables (migration 117) are not in this database yet." };

  const sql = getSql();
  let runId: number | null = null;
  if (!dryRun) {
    const busy = (await sql`
      SELECT 1 FROM ava_nightly_runs WHERE finished_at IS NULL AND started_at > now() - make_interval(mins => ${RUN_LOCK_MINUTES}) LIMIT 1
    `) as unknown[];
    if (busy.length) return { ...result, why: "Another nightly check is running." };
    const rows = (await sql`INSERT INTO ava_nightly_runs (summary) VALUES (${JSON.stringify({ by: options.by ?? "cron" })}::jsonb) RETURNING id`) as { id: number }[];
    runId = rows[0]?.id ?? null;
  }

  try {
    const today = easternToday();
    const [accounts, owners, managers] = await Promise.all([activeAccounts(), ownerSquares(), listBoardManagers()]);
    const managerNames = new Map(managers.map((m) => [m.id, m.name]));
    for (const owner of owners) if (owner && !managerNames.has(owner)) managerNames.set(owner, "Owner");

    // Each check on its own: one failing never stops the others.
    const checks: [CheckKey, () => Promise<Finding[]>][] = [
      ["complaints", () => checkComplaints(accounts, today)],
      ["no-visit", () => checkNoVisit(accounts, today)],
      ["supplies", () => checkSupplies(accounts, today)],
      ["sub-score", () => checkSubScores(accounts, today, dryRun, tables)],
      ["coi", () => checkCoi(accounts, today)],
      ["mood", () => checkMood(accounts)],
    ];
    const findings: Finding[] = [];
    const failed = new Set<CheckKey>();
    for (const [key, run] of checks) {
      try {
        const found = await run();
        counts[key] = found.length;
        findings.push(...found);
      } catch (error) {
        failed.add(key);
        result.errors.push(`${key}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const ranChecks = new Set(checks.map(([key]) => key).filter((key) => !failed.has(key)));
    const firstFound = dryRun ? new Map<string, string>() : await saveFindings(findings, ranChecks);
    const papers = planPapers(findings, owners, managerNames, today, firstFound);
    let questionKey = "";
    if (tables) {
      try {
        const q = await questionPaper(owners, managerNames);
        papers.push(...q.papers);
        questionKey = q.key;
        result.questions = { total: q.total, gaps: q.gaps };
      } catch (error) {
        result.errors.push(`questions: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    result.papers = papers;

    if (!dryRun) {
      for (const paper of papers) {
        const done = await writePaper(paper, paper.itemId.startsWith("ava:questions:") ? "Ava: questions" : `Ava: ${CHECK_WORDS[paper.itemId.split(":")[1] as CheckKey]?.label ?? "check"}`, paper.itemId.startsWith("ava:questions:") ? questionKey : "");
        if (done === "pinned") result.pinned += 1;
        else if (done === "updated") result.updated += 1;
        else if (done === "reopened") result.reopened += 1;
      }
      {
        const planned = new Set(papers.map((p) => p.itemId));
        const stillFound = new Set(findings.map((f) => `${f.check}|${f.subjectId}`));
        result.takenDown = await takeDownStale(planned, ranChecks, stillFound);
        // The questions paper comes down when there is nothing to say.
        if (!papers.some((p) => p.itemId.startsWith("ava:questions:"))) {
          const rows = (await sql`
            UPDATE handoff_items SET board_done_at = now(), board_done_by = 'Ava: all clear'
            WHERE kind = 'note' AND left(item_id, 14) = 'ava:questions:' AND board_pinned_at IS NOT NULL AND board_done_at IS NULL
            RETURNING item_id
          `) as unknown[];
          result.takenDown += rows.length;
        }
      }
      // Ava starts conversations about what was first found in this run (each person only their own accounts).
      try {
        result.pushes = await startConversations(3);
      } catch (error) {
        result.errors.push(`pushes: ${error instanceof Error ? error.message : String(error)}`);
      }
      // Trust levels: a "Do and tell" kind undone twice in 7 days goes back to "Ask" (also checked right after each undo).
      try {
        await demoteAfterUndos(ownerSquares);
      } catch (error) {
        result.errors.push(`trust: ${error instanceof Error ? error.message : String(error)}`);
      }
      // Habit notes for the owner to approve (the person's own questions and changes only).
      try {
        result.habits = await suggestHabits();
      } catch (error) {
        result.errors.push(`habits: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    result.ran = true;
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
  }

  if (runId !== null) {
    const summary = { by: options.by ?? "cron", counts, pinned: result.pinned, updated: result.updated, reopened: result.reopened, takenDown: result.takenDown, questions: result.questions, papers: result.papers.length, pushes: result.pushes ?? null, habits: result.habits ?? 0 };
    await sql`
      UPDATE ava_nightly_runs SET finished_at = now(), ok = ${result.errors.length === 0}, summary = ${JSON.stringify(summary)}::jsonb, error = ${result.errors.join(" | ").slice(0, 2000)}
      WHERE id = ${runId}
    `.catch(() => undefined);
  }
  return result;
}

export type LastRun = { startedAt: string; finishedAt: string | null; ok: boolean | null; summary: Record<string, unknown>; error: string };

export async function lastNightlyRun(): Promise<LastRun | null> {
  if (!(await avaTablesReady())) return null;
  const rows = (await getSql()`
    SELECT started_at::text AS started_at, finished_at::text AS finished_at, ok, summary, error FROM ava_nightly_runs ORDER BY started_at DESC LIMIT 1
  `) as { started_at: string; finished_at: string | null; ok: boolean | null; summary: Record<string, unknown>; error: string }[];
  const row = rows[0];
  return row ? { startedAt: row.started_at, finishedAt: row.finished_at, ok: row.ok, summary: row.summary, error: row.error } : null;
}
