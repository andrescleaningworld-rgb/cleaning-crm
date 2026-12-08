// Settings -> Assistants (migration 113): who may use voice actions, and
// each person's own voice key. Server only.
//
//   - The owner turns each person on or off. Off = every assistant call by
//     that person is refused at once (lib/assistant/core.ts).
//   - Each person makes their own voice key while logged in, for Muse voice.
//     It is shown once; only its SHA-256 hash is kept. Making a new one
//     replaces the old; Remove takes it away. The owner can remove anyone's.
//   - Everyone in the list is an active Staff Manager (the same list the
//     login page shows). Someone who has not set a password has no login yet:
//     they can't be turned on until they do.

import { getSql } from "@/lib/db";
import { getIdentityRoster } from "@/lib/managerAccounts";
import { hashKey, newVoiceKey } from "@/lib/assistant/core";

export type AccessPerson = {
  /** manager_accounts.id; "" when this person has no login yet. */
  managerAccountId: string;
  staffId: string;
  name: string;
  role: "manager" | "owner" | "";
  hasLogin: boolean;
  enabled: boolean;
  hasKey: boolean;
  keyHint: string;
  keyMadeAt: string | null;
  keyUsedAt: string | null;
};

export type AssistantActivity = { id: string; when: string; person: string; assistant: string; action: string; say: string; status: string };

type AccessRow = { manager_account_id: string; enabled: boolean; key_hash: string | null; key_hint: string; key_made_at: string | null; key_used_at: string | null };

const iso = (value: string | null) => (value ? new Date(value).toISOString() : null);

export async function listAccess(): Promise<AccessPerson[]> {
  const sql = getSql();
  const [roster, roles, access] = await Promise.all([
    getIdentityRoster(),
    sql`SELECT id, role FROM manager_accounts` as unknown as Promise<{ id: string; role: string }[]>,
    sql`SELECT manager_account_id, enabled, key_hash, key_hint, key_made_at, key_used_at FROM assistant_access` as unknown as Promise<AccessRow[]>,
  ]);
  const roleOf = new Map(roles.map((r) => [r.id, r.role === "owner" ? "owner" : "manager"] as const));
  const accessOf = new Map(access.map((a) => [a.manager_account_id, a]));
  return roster
    .map((person): AccessPerson => {
      const id = person.accountId ?? "";
      const row = id ? accessOf.get(id) : undefined;
      const hasLogin = Boolean(id) && !person.needsSetup;
      return {
        managerAccountId: id,
        staffId: person.staffId,
        name: person.name,
        role: id ? (roleOf.get(id) ?? "manager") : "",
        hasLogin,
        enabled: hasLogin && row?.enabled === true,
        hasKey: Boolean(row?.key_hash),
        keyHint: row?.key_hint ?? "",
        keyMadeAt: iso(row?.key_made_at ?? null),
        keyUsedAt: iso(row?.key_used_at ?? null),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Owner only (the route checks). Only someone with their own login can be turned on. */
export async function setEnabled(managerAccountId: string, enabled: boolean, by: string): Promise<boolean> {
  const person = (await listAccess()).find((p) => p.managerAccountId === managerAccountId);
  if (!person || (enabled && !person.hasLogin)) return false;
  await getSql()`
    INSERT INTO assistant_access (manager_account_id, enabled, changed_by, changed_at)
    VALUES (${managerAccountId}, ${enabled}, ${by}, now())
    ON CONFLICT (manager_account_id) DO UPDATE SET enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, changed_at = now()
  `;
  return true;
}

/** The person's own new key (replaces any old one). Returned once, never stored. */
export async function makeKey(managerAccountId: string, by: string): Promise<string> {
  const key = newVoiceKey();
  await getSql()`
    INSERT INTO assistant_access (manager_account_id, key_hash, key_hint, key_made_at, key_used_at, changed_by, changed_at)
    VALUES (${managerAccountId}, ${hashKey(key)}, ${key.slice(-4)}, now(), NULL, ${by}, now())
    ON CONFLICT (manager_account_id) DO UPDATE
      SET key_hash = EXCLUDED.key_hash, key_hint = EXCLUDED.key_hint, key_made_at = now(), key_used_at = NULL,
          changed_by = EXCLUDED.changed_by, changed_at = now()
  `;
  return key;
}

export async function removeKey(managerAccountId: string, by: string): Promise<void> {
  await getSql()`
    UPDATE assistant_access SET key_hash = NULL, key_hint = '', key_made_at = NULL, key_used_at = NULL, changed_by = ${by}, changed_at = now()
    WHERE manager_account_id = ${managerAccountId}
  `;
}

/** The last assistant actions and reads: everyone's for the owner, else the person's own. */
export async function recentActivity(managerAccountId: string | null, limit = 30): Promise<AssistantActivity[]> {
  const sql = getSql();
  const rows = (
    managerAccountId
      ? await sql`SELECT id, created_at, actor_name, assistant, action, say, status FROM assistant_actions WHERE manager_account_id = ${managerAccountId} ORDER BY created_at DESC LIMIT ${limit}`
      : await sql`SELECT id, created_at, actor_name, assistant, action, say, status FROM assistant_actions ORDER BY created_at DESC LIMIT ${limit}`
  ) as { id: string; created_at: string; actor_name: string; assistant: string; action: string; say: string; status: string }[];
  return rows.map((r) => ({ id: r.id, when: new Date(r.created_at).toISOString(), person: r.actor_name, assistant: r.assistant, action: r.action, say: r.say, status: r.status }));
}
