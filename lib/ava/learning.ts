// Ava learns, with the owner's OK (migration 117). Server only.
//
//   logQuestion        every question asked of Ava (the person's own words) and
//                      whether the guide had an answer: the nightly paper of
//                      guide gaps and question patterns reads these.
//   addCorrection      the person told Ava she was wrong (her log_correction
//                      tool): what she said, what they said is right.
//   suggestNotesAfterChat  when a conversation ends: a small model reads ONLY
//                      what the person said (never Ava's look-ups, never what
//                      customers or subs wrote) and suggests up to 2 notes.
//   listSuggestions / decideSuggestion   the owner's Approve/Reject list
//                      (Settings -> Assistants): approve as that person's own
//                      note or as a company note (the text can be edited
//                      first), or reject. Nothing is used until approved.
//
// Every function is quiet before migration 117 (avaTablesReady): nothing is
// kept, and nothing breaks.

import { getSql } from "@/lib/db";
import { logActivity } from "@/lib/activityLog";
import { avaTablesReady } from "@/lib/ava/ready";
import { claude, HELPER_MODEL } from "@/lib/claude/client";
import { addNoteForPerson, getNotes, type NoteOwner } from "@/lib/claude/personal";
import { addCompanyNote, getCompanyNotes } from "@/lib/claude/company-notes";

const clip = (text: unknown, max: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Pending suggestions kept at most (older ones beyond this are not added: the owner reviews first). */
const MAX_PENDING = 200;

/* ---------- questions ---------- */

export async function logQuestion(person: NoteOwner, asked: string, guide: { searched: boolean; missed: boolean }): Promise<void> {
  const text = clip(asked, 500);
  if (!text || !(await avaTablesReady())) return;
  try {
    await getSql()`
      INSERT INTO ava_questions (person_account_id, person_name, asked, guide_searched, guide_missed)
      VALUES (${person.managerAccountId}, ${clip(person.name, 80)}, ${text}, ${guide.searched}, ${guide.missed})
    `;
  } catch (error) {
    console.error("[ava] question log:", error instanceof Error ? error.message : error);
  }
}

/* ---------- suggestions ---------- */

async function pendingCount(): Promise<number> {
  const rows = (await getSql()`SELECT count(*)::int AS n FROM ava_suggestions WHERE status = 'pending'`) as { n: number }[];
  return rows[0]?.n ?? 0;
}

/** The person corrected Ava. The text Ava hears back. */
export async function addCorrection(person: NoteOwner, input: { avaSaid: string; personSaid: string; fact: string }): Promise<string> {
  if (!(await avaTablesReady())) return "Noted for this conversation (the correction list isn't set up yet).";
  const fact = clip(input.fact, 300);
  if (!fact) return "Say in one sentence what the right answer is.";
  if ((await pendingCount()) >= MAX_PENDING) return "Noted for this conversation; the owner's review list is full right now.";
  await getSql()`
    INSERT INTO ava_suggestions (kind, source, person_account_id, person_name, text, ava_said, person_said)
    VALUES ('correction', 'correction', ${person.managerAccountId}, ${clip(person.name, 80)}, ${fact}, ${clip(input.avaSaid, 500)}, ${clip(input.personSaid, 500)})
  `;
  return "Logged for the owner to review. Use the right answer from now on in this conversation.";
}

const SUGGEST_SCHEMA = {
  type: "object",
  properties: {
    notes: {
      type: "array",
      items: {
        type: "object",
        properties: { note: { type: "string" }, why: { type: "string" } },
        required: ["note", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["notes"],
  additionalProperties: false,
} as const;

const SUGGEST_SYSTEM = `You read what ONE staff member of a cleaning company said to their AI assistant, Ava, in one conversation (only their own words are given). Suggest at most 2 short notes Ava should keep for this person's next conversations.

A good note is a lasting preference or fact about how THIS person works, that they said themselves: how they like answers ("give me the count first"), what they cover ("I do Paramus on Fridays"), who they usually hand things to, words they use for things.
Not a note: a one-off request, anything about one complaint or one day, anything that only repeats what Ava can look up, anything they are quoting from a customer or a sub, anything about money.
Each note: under 25 words, in the language they spoke, written as an instruction to Ava ("Always…", "Greg covers…"). "why": a few words on what they said that shows it.
Most conversations have nothing worth keeping: then return an empty list.`;

/**
 * When a conversation ends. saidByPerson = only the person's own turns, oldest
 * first. Returns how many suggestions were added.
 */
export async function suggestNotesAfterChat(person: NoteOwner, saidByPerson: string[]): Promise<number> {
  const turns = saidByPerson.map((text) => clip(text, 600)).filter(Boolean).slice(-20);
  // One-line chats rarely teach anything worth keeping.
  if (turns.length < 2 || !(await avaTablesReady())) return 0;
  const client = claude();
  if (!client) return 0;
  try {
    if ((await pendingCount()) >= MAX_PENDING) return 0;
    const [mine, company] = await Promise.all([getNotes(person), getCompanyNotes()]);
    const known = [...mine, ...company.map((note) => note.text)];
    const response = await client.messages.create({
      model: HELPER_MODEL,
      max_tokens: 600,
      system: SUGGEST_SYSTEM,
      output_config: { format: { type: "json_schema", schema: SUGGEST_SCHEMA } },
      messages: [
        {
          role: "user",
          content: `Notes Ava already keeps (do not repeat them):\n${known.map((note) => `- ${note}`).join("\n") || "(none)"}\n\nWhat ${clip(person.name, 60)} said, in order:\n${turns.map((text, index) => `${index + 1}. ${text}`).join("\n")}`,
        },
      ],
    });
    const text = response.content.find((block) => block.type === "text");
    const parsed = JSON.parse(text && text.type === "text" ? text.text : "{}") as { notes?: { note?: string; why?: string }[] };
    const lowerKnown = new Set(known.map((note) => note.toLowerCase()));
    const notes = (parsed.notes ?? [])
      .map((item) => ({ note: clip(item.note, 200), why: clip(item.why, 200) }))
      .filter((item) => item.note && !lowerKnown.has(item.note.toLowerCase()))
      .slice(0, 2);
    for (const item of notes) {
      await getSql()`
        INSERT INTO ava_suggestions (kind, source, person_account_id, person_name, text, why)
        VALUES ('note', 'after-chat', ${person.managerAccountId}, ${clip(person.name, 80)}, ${item.note}, ${item.why})
      `;
    }
    return notes.length;
  } catch (error) {
    console.error("[ava] after-chat suggestions:", error instanceof Error ? error.message : error);
    return 0;
  }
}

/* ---------- the owner's Approve/Reject list ---------- */

export type Suggestion = {
  id: string;
  kind: "note" | "correction";
  source: string;
  personAccountId: string;
  personName: string;
  text: string;
  avaSaid: string;
  personSaid: string;
  why: string;
  createdAt: string;
};

export async function listSuggestions(): Promise<Suggestion[]> {
  if (!(await avaTablesReady())) return [];
  const rows = (await getSql()`
    SELECT id::text AS id, kind, source, person_account_id, person_name, text, ava_said, person_said, why, created_at::text AS created_at
    FROM ava_suggestions WHERE status = 'pending' ORDER BY created_at LIMIT ${MAX_PENDING}
  `) as { id: string; kind: "note" | "correction"; source: string; person_account_id: string; person_name: string; text: string; ava_said: string; person_said: string; why: string; created_at: string }[];
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    source: row.source,
    personAccountId: row.person_account_id,
    personName: row.person_name,
    text: row.text,
    avaSaid: row.ava_said,
    personSaid: row.person_said,
    why: row.why,
    createdAt: row.created_at,
  }));
}

export type Decision = "personal" | "company" | "reject";

/** The owner decides. text = the note as the owner edited it (approve only). */
export async function decideSuggestion(owner: NoteOwner, id: string, decision: Decision, text: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (owner.role !== "owner") return { ok: false, error: "Only the owner can approve or reject Ava's suggestions." };
  if (!(await avaTablesReady())) return { ok: false, error: "Ava's learning isn't set up on this database yet." };
  const sql = getSql();
  const rows = (await sql`
    SELECT id::text AS id, kind, person_account_id, person_name, text FROM ava_suggestions WHERE id = ${Number(id) || 0} AND status = 'pending'
  `) as { id: string; kind: string; person_account_id: string; person_name: string; text: string }[];
  const row = rows[0];
  if (!row) return { ok: false, error: "That suggestion is gone. Reload the page." };
  const note = clip(text || row.text, decision === "company" ? 300 : 200);

  if (decision === "personal") {
    if (!row.person_account_id) return { ok: false, error: "We don't know whose note this is. Approve it as a company note or reject it." };
    const added = await addNoteForPerson({ managerAccountId: row.person_account_id, name: row.person_name, role: "manager" }, note, owner.name);
    if (!added.ok) return added;
  } else if (decision === "company") {
    const added = await addCompanyNote(owner, note);
    if (!added.ok) return added;
  }

  await sql`
    UPDATE ava_suggestions SET status = ${decision === "reject" ? "rejected" : "approved"}, approved_as = ${decision === "reject" ? "" : decision},
      text = ${decision === "reject" ? row.text : note}, decided_by = ${owner.name}, decided_at = now()
    WHERE id = ${Number(row.id)}
  `;
  await logActivity({
    actorAccountId: owner.managerAccountId,
    actorRole: owner.role,
    actorName: owner.name,
    action: "update",
    entityType: "ava-suggestion",
    entityId: row.id,
    detail: `${decision === "reject" ? "Rejected" : decision === "company" ? "Approved as a company note" : `Approved as ${row.person_name}'s note`} (${row.kind}): ${note}`.slice(0, 500),
    source: "admin",
  }).catch(() => undefined);
  return { ok: true };
}
