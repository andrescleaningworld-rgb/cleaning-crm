// Ava's company notes (Dec 11 2026). Server only.
//
// Short rules the OWNER writes for everyone's Ava ("Call accounts 'buildings'
// when talking to customers", "Greg covers Paramus on Fridays"). Every
// person's Ava follows them; only the owner adds, edits or removes them, in
// Settings → Assistants (app/api/ava/notes). Managers see them there,
// read-only. Ava never writes them herself.
//
// Kept in feature_settings under "ava-company-notes" (no migration). That key
// is not one of the editable settings keys, so /api/feature-settings can't
// change it. Each change is in the Activity Log.

import { randomUUID } from "node:crypto";
import { getSql } from "@/lib/db";
import { logActivity } from "@/lib/activityLog";
import type { NoteOwner } from "@/lib/claude/personal";

export const MAX_COMPANY_NOTES = 50;
export const COMPANY_NOTE_CHARS = 300;
const KEY = "ava-company-notes";

export type CompanyNote = { id: string; text: string; by: string; at: string };

const clip = (text: unknown, max: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export async function getCompanyNotes(): Promise<CompanyNote[]> {
  try {
    const rows = (await getSql()`SELECT value FROM feature_settings WHERE key = ${KEY} LIMIT 1`) as { value: { notes?: unknown } }[];
    const notes = rows[0]?.value?.notes;
    if (!Array.isArray(notes)) return [];
    return notes
      .map((note) => {
        const n = (note ?? {}) as Record<string, unknown>;
        return { id: clip(n.id, 60), text: clip(n.text, COMPANY_NOTE_CHARS), by: clip(n.by, 80), at: clip(n.at, 40) };
      })
      .filter((note) => note.id && note.text)
      .slice(0, MAX_COMPANY_NOTES);
  } catch {
    return [];
  }
}

async function save(notes: CompanyNote[], by: string): Promise<void> {
  await getSql()`
    INSERT INTO feature_settings (key, value, updated_by, updated_at)
    VALUES (${KEY}, ${JSON.stringify({ notes })}::jsonb, ${by}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
  `;
}

async function log(owner: NoteOwner, detail: string): Promise<void> {
  await logActivity({ actorAccountId: owner.managerAccountId, actorRole: owner.role, actorName: owner.name, action: "update", entityType: "ava-company-note", entityId: KEY, detail: detail.slice(0, 500), source: "admin" }).catch(() => undefined);
}

type Result = { ok: true } | { ok: false; error: string };
const ownerOnly = (owner: NoteOwner): Result | null => (owner.role === "owner" ? null : { ok: false, error: "Only the owner can change company notes." });

export async function addCompanyNote(owner: NoteOwner, text: string): Promise<Result> {
  const refused = ownerOnly(owner);
  if (refused) return refused;
  const clean = clip(text, COMPANY_NOTE_CHARS);
  if (!clean) return { ok: false, error: "Type the note first." };
  const notes = await getCompanyNotes();
  if (notes.some((note) => note.text.toLowerCase() === clean.toLowerCase())) return { ok: false, error: "That note is already there." };
  if (notes.length >= MAX_COMPANY_NOTES) return { ok: false, error: `There are already ${MAX_COMPANY_NOTES} company notes. Remove one first.` };
  await save([...notes, { id: randomUUID(), text: clean, by: owner.name, at: new Date().toISOString() }], owner.name);
  await log(owner, `Company note added: ${clean}`);
  return { ok: true };
}

export async function editCompanyNote(owner: NoteOwner, id: string, text: string): Promise<Result> {
  const refused = ownerOnly(owner);
  if (refused) return refused;
  const clean = clip(text, COMPANY_NOTE_CHARS);
  if (!clean) return { ok: false, error: "Type the note first." };
  const notes = await getCompanyNotes();
  const old = notes.find((note) => note.id === id);
  if (!old) return { ok: false, error: "That note is gone. Reload the page." };
  await save(notes.map((note) => (note.id === id ? { ...note, text: clean, by: owner.name, at: new Date().toISOString() } : note)), owner.name);
  await log(owner, `Company note changed: ${old.text} → ${clean}`);
  return { ok: true };
}

export async function removeCompanyNote(owner: NoteOwner, id: string): Promise<Result> {
  const refused = ownerOnly(owner);
  if (refused) return refused;
  const notes = await getCompanyNotes();
  const old = notes.find((note) => note.id === id);
  if (!old) return { ok: false, error: "That note is gone. Reload the page." };
  await save(notes.filter((note) => note.id !== id), owner.name);
  await log(owner, `Company note removed: ${old.text}`);
  return { ok: true };
}
