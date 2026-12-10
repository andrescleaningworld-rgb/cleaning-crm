// The Personal Assistant's per-person side (Dec 10 2026). Server only.
//
//   Notes   short things a person asked it to keep ("always show me Greg's stops
//           first"): at most 10, 200 letters each, theirs only. Kept in
//           feature_settings under "assistant-notes:<their login id>" (a table
//           that already exists; the settings pages read only their own keys,
//           so these rows are never seen there). No migration needed.
//   Heads-up  one sentence when they open the assistant: papers stuck in their
//           Pin Board square, new complaints on their accounts, to-dos due
//           today. Worked out here (no AI call), so it is instant.

import { getSql } from "@/lib/db";
import { logActivity } from "@/lib/activityLog";
import { listPapers } from "@/lib/pg/board";
import type { Actor } from "@/lib/assistant/registry";

export const MAX_NOTES = 10;
const NOTE_CHARS = 200;
/** A paper in someone's square this long is "stuck". */
const STUCK_DAYS = 3;

const keyOf = (actor: Actor) => `assistant-notes:${actor.managerAccountId}`;
const clip = (text: unknown, max: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
export const firstName = (actor: Actor) => clip(actor.name, 60).split(" ")[0] || actor.name;

export async function getNotes(actor: Actor): Promise<string[]> {
  try {
    const rows = (await getSql()`SELECT value FROM feature_settings WHERE key = ${keyOf(actor)} LIMIT 1`) as { value: { notes?: unknown } }[];
    const notes = rows[0]?.value?.notes;
    return Array.isArray(notes) ? notes.map((note) => clip(note, NOTE_CHARS)).filter(Boolean).slice(0, MAX_NOTES) : [];
  } catch {
    return [];
  }
}

async function saveNotes(actor: Actor, notes: string[]): Promise<void> {
  await getSql()`
    INSERT INTO feature_settings (key, value, updated_by, updated_at)
    VALUES (${keyOf(actor)}, ${JSON.stringify({ notes })}::jsonb, ${actor.name}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
  `;
}

async function logNote(actor: Actor, detail: string): Promise<void> {
  await logActivity({ actorAccountId: actor.managerAccountId, actorRole: actor.role, actorName: `Personal Assistant for ${actor.name}`, action: "update", entityType: "assistant-note", entityId: actor.managerAccountId, detail: detail.slice(0, 500), source: "admin" }).catch(() => undefined);
}

/** Keeps one note. The text the person hears back. */
export async function rememberNote(actor: Actor, note: string): Promise<string> {
  const text = clip(note, NOTE_CHARS);
  if (!text) return "Nothing to remember: say what to keep.";
  const notes = await getNotes(actor);
  if (notes.some((n) => n.toLowerCase() === text.toLowerCase())) return `Already kept: "${text}".`;
  if (notes.length >= MAX_NOTES) return `There are already ${MAX_NOTES} notes. Ask to forget one first. They are: ${notes.map((n) => `"${n}"`).join("; ")}.`;
  await saveNotes(actor, [...notes, text]);
  await logNote(actor, `Remember: ${text}`);
  return `Kept: "${text}".`;
}

/** Drops the notes matching these words ("all" = every note). */
export async function forgetNote(actor: Actor, words: string): Promise<string> {
  const notes = await getNotes(actor);
  const asked = clip(words, NOTE_CHARS).toLowerCase();
  if (notes.length === 0) return "There are no notes to forget.";
  const all = /^(all|everything|todo|todas?)$/.test(asked);
  const parts = asked.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  const gone = all ? notes : notes.filter((note) => parts.length > 0 && parts.every((w) => note.toLowerCase().includes(w)));
  if (gone.length === 0) return `No note matches. The notes are: ${notes.map((n) => `"${n}"`).join("; ")}.`;
  await saveNotes(actor, notes.filter((note) => !gone.includes(note)));
  await logNote(actor, `Forget: ${gone.join(" | ")}`);
  return `Forgot: ${gone.map((n) => `"${n}"`).join("; ")}.`;
}

/* ---------- the heads-up ---------- */

export type HeadsUp = { say: string; stuckPins: number; newComplaints: number; dueToday: number };

const countOf = (rows: unknown) => Number((rows as { n: number }[])[0]?.n ?? 0);

/** One sentence: hello by first name, then anything urgent for this person. Never throws. */
export async function headsUp(actor: Actor): Promise<HeadsUp> {
  const es = actor.language === "es";
  const hello = es ? `Hola ${firstName(actor)}.` : `Hi ${firstName(actor)}.`;
  const sql = getSql();
  const staffId = actor.staffId;
  const settled = await Promise.allSettled([
    // Papers in their own square for STUCK_DAYS or more (or flagged red).
    listPapers().then(({ papers }) => papers.filter((p) => !p.mirror && staffId && p.square === staffId && (p.alert || (Date.now() - Date.parse(p.pinnedAt)) / 86_400_000 >= STUCK_DAYS)).length),
    // Complaints made in the last 2 days, still open, on accounts they manage.
    sql`
      SELECT count(*)::int AS n FROM complaints c
      JOIN accounts a ON a.id = c.account_ref
      JOIN managers m ON m.id = a.manager_id
      WHERE m.staff_id = ${staffId} AND c.created_at > now() - interval '2 days'
        AND NOT (c.status ILIKE 'closed%' OR c.status ILIKE 'resolved%' OR c.status ILIKE 'merged%')
    `.then(countOf),
    // Their to-dos due today (New York), and CW Now to-dos they sent that are due today and still open.
    sql`
      SELECT
        (SELECT count(*) FROM todos WHERE due_date = (now() AT TIME ZONE 'America/New_York')::date
           AND lower(btrim(status)) NOT IN ('done', 'cancelled', 'canceled') AND lower(btrim(assigned_to)) = lower(btrim(${actor.name})))
      + (SELECT count(*) FROM cw_now_tasks WHERE due_date = (now() AT TIME ZONE 'America/New_York')::date
           AND status NOT IN ('done', 'cancelled') AND created_by_staff_id = ${staffId}) AS n
    `.then(countOf),
  ]);
  const [stuckPins, newComplaints, dueToday] = settled.map((result) => (result.status === "fulfilled" ? Number(result.value) : 0));
  const parts: string[] = [];
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (es) {
    if (stuckPins) parts.push(`${plural(stuckPins, "papel atascado", "papeles atascados")} en tu cuadro del tablero`);
    if (newComplaints) parts.push(`${plural(newComplaints, "queja nueva", "quejas nuevas")} en tus cuentas`);
    if (dueToday) parts.push(`${plural(dueToday, "tarea", "tareas")} para hoy`);
  } else {
    if (stuckPins) parts.push(`${plural(stuckPins, "paper", "papers")} stuck in your board square for ${STUCK_DAYS}+ days`);
    if (newComplaints) parts.push(`${plural(newComplaints, "new complaint", "new complaints")} on your accounts`);
    if (dueToday) parts.push(`${plural(dueToday, "to-do", "to-dos")} due today`);
  }
  const list = parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} ${es ? "y" : "and"} ${parts[parts.length - 1]}`;
  const say = parts.length ? `${hello} ${es ? "Atención" : "Heads-up"}: ${list}.` : `${hello} ${es ? "Nada urgente para ti ahora." : "Nothing urgent for you right now."}`;
  return { say, stuckPins, newComplaints, dueToday };
}
