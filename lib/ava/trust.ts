// Ava's trust levels (Part D, Dec 2026). Server only. One level per kind of
// change, company-wide, set only by the owner (Settings -> Assistants -> "Ava:
// trust levels"):
//
//   suggest   Ava only says what she would do; she does not prepare it.
//   ask       today's way: she prepares it, reads it back, and it is saved only
//             after the person says yes. The default for every kind.
//   do        "Do and tell": when the request is clear, she does it at once and
//             says it is done; "undo" still puts it back.
//
// Never past "ask" (CAPPED): money (extra jobs), anything customers see
// (complaint status and closing, account contact details that can change the
// portal login), and texts and CW Now to-dos (they reach subs and crews). A kind
// Ava gets later and that is not listed here is capped too until it is.
//
// Safety: two undos of the same kind within 7 days put it back to "ask" by
// itself, with a paper in the owner's square. Every change is in the Activity
// Log. Kept in feature_settings "ava-trust-levels" (no migration).
//
// The record next to each kind (last 90 days, from assistant_actions): times
// done, times the person said no to the read-back, times undone.

import { getSql } from "@/lib/db";
import { logActivity } from "@/lib/activityLog";
import type { NoteOwner } from "@/lib/claude/personal";

export type TrustLevel = "suggest" | "ask" | "do";
const KEY = "ava-trust-levels";

/** Every kind of change Ava can make, in plain words; capped = never past "ask". */
export const TRUST_ACTIONS: { name: string; label: string; capped: boolean; why?: string }[] = [
  { name: "log_visit", label: "Log a visit", capped: false },
  { name: "pin", label: "Pin a paper on the Board", capped: false },
  { name: "pin_done", label: "Mark a Board paper Done", capped: false },
  { name: "add_account_update", label: "Add an account update", capped: false },
  { name: "edit_visit", label: "Change a visit", capped: false },
  { name: "mark_supply_order", label: "Mark a supply order", capped: false },
  { name: "add_extra_job", label: "Add an extra job", capped: true, why: "money" },
  { name: "add_complaint", label: "Add a complaint", capped: true, why: "can text the sub" },
  { name: "update_complaint", label: "Update a complaint", capped: true, why: "the customer sees it" },
  { name: "close_complaint", label: "Close a complaint", capped: true, why: "the customer sees it" },
  { name: "edit_account", label: "Change account contact details", capped: true, why: "can change the customer's portal login" },
  { name: "text_person", label: "Text a person", capped: true, why: "a text" },
  { name: "add_cw_now_task", label: "Add a CW Now to-do", capped: true, why: "goes to the crew" },
  { name: "cancel_cw_now_task", label: "Cancel a CW Now to-do", capped: true, why: "goes to the crew" },
];
const BY_NAME = new Map(TRUST_ACTIONS.map((action) => [action.name, action]));

export const isTrustLevel = (value: unknown): value is TrustLevel => value === "suggest" || value === "ask" || value === "do";
/** A capped kind (or one not listed) can be "suggest" or "ask", never "do". */
const allowed = (name: string, level: TrustLevel): TrustLevel => (level === "do" && (BY_NAME.get(name)?.capped ?? true) ? "ask" : level);

/** The level of every kind (missing = "ask"). */
export async function getTrustLevels(): Promise<Record<string, TrustLevel>> {
  const out: Record<string, TrustLevel> = {};
  for (const action of TRUST_ACTIONS) out[action.name] = "ask";
  try {
    const rows = (await getSql()`SELECT value FROM feature_settings WHERE key = ${KEY} LIMIT 1`) as { value: { levels?: Record<string, unknown> } }[];
    const saved = rows[0]?.value?.levels ?? {};
    for (const [name, level] of Object.entries(saved)) if (BY_NAME.has(name) && isTrustLevel(level)) out[name] = allowed(name, level);
  } catch {
    /* settings not readable: everything stays "ask" */
  }
  return out;
}

export async function trustLevelOf(name: string): Promise<TrustLevel> {
  if (!BY_NAME.has(name)) return "ask";
  return (await getTrustLevels())[name] ?? "ask";
}

async function save(levels: Record<string, TrustLevel>, by: string): Promise<void> {
  await getSql()`
    INSERT INTO feature_settings (key, value, updated_by, updated_at)
    VALUES (${KEY}, ${JSON.stringify({ levels })}::jsonb, ${by}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
  `;
}

const WORD: Record<TrustLevel, string> = { suggest: "Suggest", ask: "Ask", do: "Do and tell" };

/** The owner sets one kind's level. */
export async function setTrustLevel(owner: NoteOwner, name: string, level: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  if (owner.role !== "owner") return { ok: false, error: "Only the owner can change Ava's trust levels." };
  const action = BY_NAME.get(name);
  if (!action) return { ok: false, error: "Unknown kind of change." };
  if (!isTrustLevel(level)) return { ok: false, error: "Pick Suggest, Ask or Do and tell." };
  if (level === "do" && action.capped) return { ok: false, error: `"${action.label}" can never go past Ask (${action.why}).` };
  const levels = await getTrustLevels();
  const before = levels[name];
  if (before === level) return { ok: true };
  levels[name] = level;
  await save(levels, owner.name);
  await logActivity({
    actorAccountId: owner.managerAccountId,
    actorRole: owner.role,
    actorName: owner.name,
    action: "update",
    entityType: "ava-trust-level",
    entityId: name,
    detail: `Ava trust level for "${action.label}": ${WORD[before]} → ${WORD[level]}`,
    source: "admin",
  }).catch(() => undefined);
  return { ok: true };
}

/* ---------- the record ---------- */

export type TrustRecord = { name: string; done: number; saidNo: number; undone: number; undoneLast30: number; lastUndoneAt: string | null; ready: boolean };

/** Enough clean history to think about moving up: 25+ done in 90 days, at most 1 undone, none in 30 days, "no" under 10%. */
export const READY_RULE = { done: 25, undone: 1, saidNoShare: 0.1 };

export async function trustRecords(): Promise<TrustRecord[]> {
  const rows = (await getSql()`
    SELECT action,
           count(*) FILTER (WHERE status IN ('done', 'undoing', 'undone'))::int AS done,
           count(*) FILTER (WHERE status = 'expired' AND error = 'not confirmed')::int AS said_no,
           count(*) FILTER (WHERE status = 'undone')::int AS undone,
           count(*) FILTER (WHERE status = 'undone' AND COALESCE(undone_at, created_at) > now() - interval '30 days')::int AS undone_30,
           max(undone_at)::text AS last_undone
    FROM assistant_actions
    WHERE assistant = 'claude' AND kind <> 'read' AND created_at > now() - interval '90 days'
    GROUP BY action
  `.catch(() => [])) as { action: string; done: number; said_no: number; undone: number; undone_30: number; last_undone: string | null }[];
  const byAction = new Map(rows.map((row) => [row.action, row]));
  return TRUST_ACTIONS.map(({ name }) => {
    const row = byAction.get(name);
    const done = row?.done ?? 0;
    const saidNo = row?.said_no ?? 0;
    const undone = row?.undone ?? 0;
    const undoneLast30 = row?.undone_30 ?? 0;
    const ready = done >= READY_RULE.done && undone <= READY_RULE.undone && undoneLast30 === 0 && saidNo <= (done + saidNo) * READY_RULE.saidNoShare;
    return { name, done, saidNo, undone, undoneLast30, lastUndoneAt: row?.last_undone ?? null, ready };
  });
}

/* ---------- back to "ask" by itself ---------- */

/** After an undo (and each night): a "Do and tell" kind undone twice in 7 days goes back to "Ask", with a paper for the owner. */
export async function demoteAfterUndos(ownerSquares: () => Promise<string[]>): Promise<string[]> {
  const levels = await getTrustLevels();
  const trusted = Object.entries(levels).filter(([, level]) => level === "do").map(([name]) => name);
  if (trusted.length === 0) return [];
  const sql = getSql();
  const rows = (await sql`
    SELECT action, count(*)::int AS n FROM assistant_actions
    WHERE assistant = 'claude' AND status = 'undone' AND action = ANY(${trusted}) AND COALESCE(undone_at, created_at) > now() - interval '7 days'
    GROUP BY action HAVING count(*) >= 2
  `) as { action: string; n: number }[];
  if (rows.length === 0) return [];
  for (const row of rows) levels[row.action] = "ask";
  await save(levels, "Ava");
  const squares = await ownerSquares().catch(() => [""]);
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  for (const row of rows) {
    const label = BY_NAME.get(row.action)?.label ?? row.action;
    await logActivity({ actorAccountId: null, actorRole: "owner", actorName: "Ava", action: "update", entityType: "ava-trust-level", entityId: row.action, detail: `Ava trust level for "${label}": Do and tell → Ask (undone ${row.n} times in 7 days)`, source: "admin" }).catch(() => undefined);
    const data = { label: "Ava: trust level", notes: `"${label}" was undone ${row.n} times in 7 days, so Ava asks first again. Look at what went wrong, then set it in Settings → Assistants → Ava: trust levels.`, href: "/settings/assistants", recordType: "reminder", box: "" };
    for (const square of squares) {
      await sql`
        INSERT INTO handoff_items (kind, item_id, title, account_id, account_name, manager, step, data, created_by, board_pinned_at, board_square)
        VALUES ('note', ${`ava:trust:${row.action}:${square}:${day}`}, ${`Ava asks first again: ${label}`}, '', '', '', 'pinned', ${JSON.stringify(data)}::jsonb, 'Ava', now(), ${square})
        ON CONFLICT (kind, item_id) DO NOTHING
      `;
    }
  }
  return rows.map((row) => row.action);
}
