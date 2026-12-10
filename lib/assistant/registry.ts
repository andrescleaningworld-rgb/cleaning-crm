// The one set of assistant actions (docs/voice-actions-plan.md, section 2).
// Muse voice (/api/muse/actions), Drive mode, Ask Muse (the chat), and later
// the Claude connector, all call these and nothing else. Server only.
//
// Step 1 (Dec 2026): the read actions, which are exactly Ask Muse's lookups
// (lib/pg/ask-muse.ts runLookup: same permissions, money owner only).
// Step 2: the first write actions (lib/assistant/writes.ts): log_visit,
// add_cw_now_task, pin, pin_done, add_account_update. Each one is a prepare
// (checks, read-back sentence) + commit (done after "yes") + undo.
// Step 3 (Dec 9 2026, lib/assistant/writes-office.ts): add_complaint,
// add_extra_job (with its Sale; the read-back says every amount), and
// edit_account (contact name, phone, email, alarm code, access notes only).
//
// Dec 10 2026 (lib/assistant/writes-claude.ts): Ask Claude only (claudeOnly, never
// listed for Muse): update_complaint, close_complaint, cancel_cw_now_task,
// edit_visit, mark_supply_order, text_person.
//
// Never offered, whatever an assistant asks: deletes, prices / sub pay /
// status / sub of an account, status changes of existing records (except
// undoing the assistant's own action), messages to customers, settings,
// logins.

import { z } from "zod";
import { LOOKUPS, lookupList, runLookup, type Lookup, type LookupName, type Role } from "@/lib/pg/ask-muse";
import type { Language } from "@/lib/assistant/speak";
import { WRITE_ACTIONS, WriteInput } from "@/lib/assistant/writes";
import { OFFICE_WRITE_ACTIONS } from "@/lib/assistant/writes-office";
import { CLAUDE_WRITE_ACTIONS } from "@/lib/assistant/writes-claude";

export type ActionKind = "read" | "write" | "send";

/** Who is asking, through which assistant. Built only from that person's own login (lib/assistant/core.ts). */
export type Actor = {
  managerAccountId: string;
  staffId: string;
  name: string;
  role: Role;
  assistant: "muse-voice" | "claude" | "ask-muse";
  language: Language;
  /** How the Activity Log names it when not the assistant's own label, e.g. "Muse (drive)" (saved as muse-voice). */
  via?: string;
  /** Where links in texts point (the request's origin). */
  origin?: string;
};

/** What prepare found: the read-back sentence, and what commit needs (saved with the pending action). */
export type Draft = { ok: true; say: string; data: Record<string, unknown>; accountId?: string; subId?: string } | { ok: false; say: string };
export type Done = { resultType: string; resultId: string; say: string };
export type UndoResult = { ok: boolean; say: string };
export type DoneRecord = { id: string; action: string; draft: Record<string, unknown>; resultType: string; resultId: string; confirmedAt: string };

type Base = { name: string; about: string; ownerOnly?: boolean; /** Only Ask Claude may use it (Muse never lists or runs it). */ claudeOnly?: boolean; input: z.ZodType<Record<string, unknown>> };
export type ReadAction = Base & { kind: "read"; read: (input: Record<string, unknown>, actor: Actor) => Promise<string> };
export type WriteAction = Base & {
  kind: "write" | "send";
  prepare: (input: Record<string, unknown>, actor: Actor) => Promise<Draft>;
  commit: (data: Record<string, unknown>, actor: Actor) => Promise<Done>;
  /** Left out: this action cannot be undone (the read-back must say so). */
  undo?: (record: DoneRecord, actor: Actor) => Promise<UndoResult>;
};
export type AssistantAction = ReadAction | WriteAction;

// The same fields Ask Muse's lookups take (app/api/ask-muse/route.ts LookupSchema), minus the tool name.
export const LookupInput = z
  .object({
    accountId: z.string().max(80),
    name: z.string().max(120),
    manager: z.string().max(80),
    status: z.string().max(40),
    city: z.string().max(80),
    days: z.number(),
    from: z.string().max(10),
    to: z.string().max(10),
    sub: z.string().max(80),
    weekdays: z.string().max(120),
    time: z.string().max(20),
    minutes: z.number(),
    near: z.string().max(120),
    miles: z.number(),
  })
  .partial();

const OWNER_ONLY_LOOKUPS: LookupName[] = ["sales_totals"];

/** "find_accounts {name?, …}: what it is" → what it is, per lookup, from Ask Muse's own list. */
function lookupAbout(name: LookupName): string {
  const line = lookupList("owner")
    .split("\n")
    .find((row) => row.startsWith(`${name} `) || row.startsWith(`${name}:`));
  return line ? line.slice(name.length).trim() : name;
}

const actions = new Map<string, AssistantAction>();

for (const name of LOOKUPS) {
  actions.set(name, {
    name,
    kind: "read",
    about: lookupAbout(name),
    ownerOnly: OWNER_ONLY_LOOKUPS.includes(name),
    input: LookupInput,
    read: (input, actor) => runLookup({ ...(input as Omit<Lookup, "tool">), tool: name }, { role: actor.role, name: actor.name, staffId: actor.staffId }),
  });
}

for (const action of [...WRITE_ACTIONS, ...OFFICE_WRITE_ACTIONS, ...CLAUDE_WRITE_ACTIONS]) actions.set(action.name, action);

/** The write actions' names (Drive mode and Ask Muse offer these besides the lookups). */
export const WRITE_NAMES = [...WRITE_ACTIONS, ...OFFICE_WRITE_ACTIONS].map((action) => action.name);

/** Every field any action takes: lookups and writes (Drive mode's one schema). */
export const AnyInput = LookupInput.extend(WriteInput.shape);

/** Later steps add their write / send actions here. */
export function addAction(action: AssistantAction): void {
  actions.set(action.name, action);
}

export function getAction(name: string): AssistantAction | null {
  return actions.get(name) ?? null;
}

/** The actions this person may use (owner-only ones only for the owner; Claude-only ones only for Ask Claude). */
export function actionsFor(role: Role, assistant: Actor["assistant"] = "ask-muse"): AssistantAction[] {
  return [...actions.values()].filter((action) => (!action.ownerOnly || role === "owner") && (!action.claudeOnly || assistant === "claude"));
}
