// Assistant actions, the core (docs/voice-actions-plan.md, sections 2-3).
// Server only. Every assistant (Muse voice now; the Claude connector and Ask
// Muse later) goes through these functions:
//
//   run(actor, name, input)   a read: answered at once.
//                             a write / send: checked and READ BACK only. It
//                             is saved as a pending action (5 minutes) and
//                             nothing is done yet.
//   confirm(actor, id)        the person said yes: the pending action is done,
//                             once, by the same person through the same
//                             assistant, before it expires.
//   undo(actor, id?)          puts back that person's own action (the last
//                             one when no id), within 24 hours.
//   recent(actor)             that person's last actions, spoken.
//
// Who: always one person, from their own CRM login (manager_accounts), never
// a shared key. Muse voice uses that person's own voice key, made by them
// while logged in (Settings -> Assistants) and stored only as a hash. The
// owner turns each person on or off there (assistant_access.enabled); off =
// everything is refused at once. A person whose Staff row is no longer an
// active Manager, or who has no password, is refused too.
//
// Every read, done action, failure and undo is written to the Activity Log as
// "<assistant> for <person>" (their own login id and role), and kept in
// assistant_actions, where the hourly limits are counted.
//
// Until migration 113 runs, ready() is false and every call says so.

import { createHash, randomBytes } from "node:crypto";
import { getSql } from "@/lib/db";
import { logActivity } from "@/lib/activityLog";
import { getIdentityRoster } from "@/lib/managerAccounts";
import { actionsFor, getAction, type Actor, type DoneRecord } from "@/lib/assistant/registry";
import { spokenLookup, spokenLine, type Language } from "@/lib/assistant/speak";
import { SayError } from "@/lib/assistant/say-error";

export type { Actor } from "@/lib/assistant/registry";
export type AssistantName = Actor["assistant"];

export const ASSISTANT_LABEL: Record<AssistantName, string> = { "muse-voice": "Muse (voice)", claude: "Personal Assistant", "ask-muse": "Ask Muse" };

/** Per person, per rolling hour (counted in assistant_actions, so they hold across Vercel instances). */
export const LIMITS = { reads: 120, prepares: 40, writes: 30, sends: 10 } as const;
export const PENDING_MINUTES = 5;
export const UNDO_HOURS = 24;

export type Answer = {
  ok: boolean;
  /** HTTP status for the routes. */
  status: number;
  /** What to say: short, plain, no links or ids. */
  say: string;
  /** A read's full text, for the assistant to think with (not to read out). */
  text?: string;
  /** A pending action: pass it back to confirm after the person says yes. */
  actionId?: string;
  expiresAt?: string;
};

const PHRASES = {
  en: {
    off: "Voice actions are turned off for you. The owner can turn them on in Settings, Assistants.",
    notReady: "Voice actions are not set up on this system yet.",
    unknown: "I can't do that by voice.",
    ownerOnly: "Only the owner can ask for that.",
    badInput: "I didn't get all of that. Say it again with the details.",
    tooMany: "That's a lot for one hour. Try again later.",
    sayYes: "Say yes to do it.",
    expired: "That one expired. Ask me again.",
    already: "That one was already done.",
    notFound: "I can't find that one. Ask me again.",
    failed: "That didn't work, nothing was saved. Try again, or do it on the page.",
    nothingToUndo: "There's nothing of yours I can undo from the last 24 hours.",
    cantUndo: "That one can't be undone by voice. Do it on the page.",
    undoFailed: "I couldn't undo that. Do it on the page.",
    noRecent: "You haven't done anything by voice lately.",
  },
  es: {
    off: "Las acciones por voz están apagadas para ti. El dueño las puede encender en Settings, Assistants.",
    notReady: "Las acciones por voz todavía no están listas en este sistema.",
    unknown: "Eso no lo puedo hacer por voz.",
    ownerOnly: "Solo el dueño puede pedir eso.",
    badInput: "No entendí todo. Dímelo otra vez con los detalles.",
    tooMany: "Es mucho para una hora. Inténtalo más tarde.",
    sayYes: "Di sí para hacerlo.",
    expired: "Eso ya venció. Pídemelo otra vez.",
    already: "Eso ya se hizo.",
    notFound: "No encuentro eso. Pídemelo otra vez.",
    failed: "No funcionó, no se guardó nada. Inténtalo otra vez o hazlo en la página.",
    nothingToUndo: "No hay nada tuyo de las últimas 24 horas que pueda deshacer.",
    cantUndo: "Eso no se puede deshacer por voz. Hazlo en la página.",
    undoFailed: "No pude deshacerlo. Hazlo en la página.",
    noRecent: "No has hecho nada por voz últimamente.",
  },
} as const;

export const phrase = (language: Language, key: keyof (typeof PHRASES)["en"]) => PHRASES[language][key];
const answer = (ok: boolean, status: number, say: string, more: Partial<Answer> = {}): Answer => ({ ok, status, say, ...more });

/* ---------- Ready, keys, people ---------- */

let tablesReady = false;
/** Migration 113 has run here. Only "yes" is remembered. */
export async function ready(): Promise<boolean> {
  if (tablesReady) return true;
  try {
    const rows = (await getSql()`
      SELECT to_regclass('public.assistant_access') IS NOT NULL AND to_regclass('public.assistant_actions') IS NOT NULL AS ok
    `) as { ok: boolean }[];
    tablesReady = rows[0]?.ok === true;
  } catch {
    return false;
  }
  return tablesReady;
}

export const hashKey = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");

/** A new voice key: shown to its person once; only its hash is kept. */
export function newVoiceKey(): string {
  return `cwv_${randomBytes(32).toString("base64url")}`;
}

/** The person behind a manager_accounts id, if they may log in today (active Staff Manager with a password). */
export async function personOf(managerAccountId: string): Promise<{ staffId: string; name: string; role: "manager" | "owner" } | null> {
  const [roster, rows] = await Promise.all([
    getIdentityRoster(),
    getSql()`SELECT role FROM manager_accounts WHERE id = ${managerAccountId} AND password_hash IS NOT NULL LIMIT 1` as unknown as Promise<{ role: string }[]>,
  ]);
  const person = roster.find((p) => p.accountId === managerAccountId && !p.needsSetup);
  if (!person || !rows[0]) return null;
  return { staffId: person.staffId, name: person.name, role: rows[0].role === "owner" ? "owner" : "manager" };
}

type ActorOrRefusal = { actor: Actor } | { refuse: Answer };

/**
 * For a logged-in person (Ask Muse, Drive mode, the Claude connector): their own login id. Refused when they are switched off.
 * ownerAlwaysOn: the owner is never refused when logged in (owner's rule, Dec 9 2026). Not for a voice key: the
 * owner's own key can still be paused with Turn off.
 */
export async function actorFor(managerAccountId: string, assistant: AssistantName, language: Language, options: { ownerAlwaysOn?: boolean } = {}): Promise<ActorOrRefusal> {
  if (!(await ready())) return { refuse: answer(false, 409, phrase(language, "notReady")) };
  const [rows, person] = await Promise.all([
    getSql()`SELECT enabled FROM assistant_access WHERE manager_account_id = ${managerAccountId} LIMIT 1` as unknown as Promise<{ enabled: boolean }[]>,
    personOf(managerAccountId),
  ]);
  if (!person) return { refuse: answer(false, 403, phrase(language, "off")) };
  const ownerOn = options.ownerAlwaysOn === true && person.role === "owner";
  if (rows[0]?.enabled !== true && !ownerOn) return { refuse: answer(false, 403, phrase(language, "off")) };
  return { actor: { managerAccountId, staffId: person.staffId, name: person.name, role: person.role, assistant, language } };
}

/** Muse voice: the person whose own voice key this is. A wrong or removed key is simply "not allowed". */
export async function actorFromVoiceKey(key: string, language: Language): Promise<ActorOrRefusal> {
  if (!(await ready())) return { refuse: answer(false, 409, phrase(language, "notReady")) };
  const given = key.trim();
  if (!given.startsWith("cwv_") || given.length < 40) return { refuse: answer(false, 401, "Not allowed.") };
  const rows = (await getSql()`
    UPDATE assistant_access SET key_used_at = now() WHERE key_hash = ${hashKey(given)} RETURNING manager_account_id
  `) as { manager_account_id: string }[];
  if (!rows[0]) return { refuse: answer(false, 401, "Not allowed.") };
  return actorFor(rows[0].manager_account_id, "muse-voice", language);
}

/* ---------- Log + limits ---------- */

const actorName = (actor: Actor) => `${actor.via || ASSISTANT_LABEL[actor.assistant]} for ${actor.name}`;

async function logIt(actor: Actor, action: "view" | "create" | "update", entityType: string, entityId: string, detail: string, accountId = "", subId = "") {
  await logActivity({
    actorAccountId: actor.managerAccountId,
    actorRole: actor.role,
    actorName: actorName(actor),
    action,
    entityType,
    entityId,
    detail: detail.slice(0, 1000),
    source: "admin",
    accountId: accountId || null,
    subId: subId || null,
  });
}

async function overLimit(actor: Actor, which: keyof typeof LIMITS): Promise<boolean> {
  const sql = getSql();
  const where =
    which === "reads"
      ? `status = 'read' AND created_at > now() - interval '1 hour'`
      : which === "prepares"
        ? `kind <> 'read' AND created_at > now() - interval '1 hour'`
        : `kind = '${which === "sends" ? "send" : "write"}' AND confirmed_at > now() - interval '1 hour'`;
  const rows = (await sql.query(`SELECT count(*)::int AS n FROM assistant_actions WHERE manager_account_id = $1 AND ${where}`, [actor.managerAccountId])) as { n: number }[];
  return Number(rows[0]?.n ?? 0) >= LIMITS[which];
}

/** Pending actions nobody said yes to in time. */
async function expireOld(actor: Actor): Promise<void> {
  await getSql()`
    UPDATE assistant_actions SET status = 'expired'
    WHERE manager_account_id = ${actor.managerAccountId} AND status = 'pending' AND expires_at <= now()
  `;
}

const newActionId = () => `AA${randomBytes(8).toString("base64url")}`;

/* ---------- The four calls ---------- */

/** The actions this person may use, for the assistant (name, read or write, what it does). */
export function listFor(actor: Actor): { name: string; kind: string; about: string }[] {
  return actionsFor(actor.role, actor.assistant).map((action) => ({ name: action.name, kind: action.kind, about: action.about }));
}

export async function run(actor: Actor, name: string, rawInput: unknown): Promise<Answer> {
  const { language } = actor;
  const action = getAction(name);
  if (!action || (action.claudeOnly && actor.assistant !== "claude")) return answer(false, 404, phrase(language, "unknown"));
  if (action.ownerOnly && actor.role !== "owner") return answer(false, 403, phrase(language, "ownerOnly"));
  const parsed = action.input.safeParse(rawInput ?? {});
  if (!parsed.success) return answer(false, 400, phrase(language, "badInput"));
  const input = parsed.data;
  const sql = getSql();

  if (action.kind === "read") {
    if (await overLimit(actor, "reads")) return answer(false, 429, phrase(language, "tooMany"));
    const text = await action.read(input, actor);
    const say = spokenLookup(name, text, language);
    const id = newActionId();
    await sql`
      INSERT INTO assistant_actions (id, assistant, manager_account_id, staff_id, actor_name, actor_role, action, kind, input, say, status, account_id, sub_id)
      VALUES (${id}, ${actor.assistant}, ${actor.managerAccountId}, ${actor.staffId}, ${actor.name}, ${actor.role}, ${name}, 'read',
              ${JSON.stringify(input)}::jsonb, ${say}, 'read', ${String(input.accountId ?? "")}, '')
    `;
    await logIt(actor, "view", "assistant-lookup", id, `${name}: ${say}`, String(input.accountId ?? ""));
    return answer(true, 200, say, { text });
  }

  await expireOld(actor);
  if (await overLimit(actor, "prepares")) return answer(false, 429, phrase(language, "tooMany"));
  const draft = await action.prepare(input, actor);
  if (!draft.ok) return answer(false, 409, draft.say);
  const id = newActionId();
  const say = `${draft.say} ${phrase(language, "sayYes")}`;
  const rows = (await sql`
    INSERT INTO assistant_actions (id, assistant, manager_account_id, staff_id, actor_name, actor_role, action, kind, input, draft, say, status, account_id, sub_id, expires_at)
    VALUES (${id}, ${actor.assistant}, ${actor.managerAccountId}, ${actor.staffId}, ${actor.name}, ${actor.role}, ${name}, ${action.kind},
            ${JSON.stringify(input)}::jsonb, ${JSON.stringify(draft.data)}::jsonb, ${draft.say}, 'pending', ${draft.accountId ?? ""}, ${draft.subId ?? ""},
            now() + make_interval(mins => ${PENDING_MINUTES}))
    RETURNING expires_at
  `) as { expires_at: string }[];
  return answer(true, 200, say, { actionId: id, expiresAt: new Date(rows[0].expires_at).toISOString() });
}

/**
 * A read that is not one of the registry's lookups (Ask Claude's database
 * search): counted in the same hourly limit and written to the Activity Log
 * like a lookup. false = over the limit (do not run it).
 */
export async function noteRead(actor: Actor, name: string, input: Record<string, unknown>, say: string): Promise<boolean> {
  if (await overLimit(actor, "reads")) return false;
  const id = newActionId();
  await getSql()`
    INSERT INTO assistant_actions (id, assistant, manager_account_id, staff_id, actor_name, actor_role, action, kind, input, say, status)
    VALUES (${id}, ${actor.assistant}, ${actor.managerAccountId}, ${actor.staffId}, ${actor.name}, ${actor.role}, ${name}, 'read',
            ${JSON.stringify(input)}::jsonb, ${say.slice(0, 500)}, 'read')
  `;
  await logIt(actor, "view", "assistant-lookup", id, `${name}: ${say}`);
  return true;
}

/** The person said anything but yes to a read-back: it is dropped (kept as "expired"), never done. */
export async function cancelPending(actor: Actor, actionId: string): Promise<boolean> {
  const id = String(actionId ?? "").trim().slice(0, 40);
  if (!id) return false;
  const rows = (await getSql()`
    UPDATE assistant_actions SET status = 'expired', error = 'not confirmed'
    WHERE id = ${id} AND manager_account_id = ${actor.managerAccountId} AND assistant = ${actor.assistant} AND status = 'pending'
    RETURNING id
  `) as { id: string }[];
  return rows.length > 0;
}

type ActionRow = {
  id: string;
  action: string;
  kind: string;
  draft: Record<string, unknown> | null;
  say: string;
  status: string;
  result_type: string;
  result_id: string;
  account_id: string;
  sub_id: string;
  confirmed_at: string | null;
  undo_until: string | null;
};

export async function confirm(actor: Actor, actionId: string): Promise<Answer> {
  const { language } = actor;
  const sql = getSql();
  await expireOld(actor);
  const id = String(actionId ?? "").trim().slice(0, 40);
  if (!id) return answer(false, 400, phrase(language, "notFound"));
  const peek = (await sql`
    SELECT kind FROM assistant_actions WHERE id = ${id} AND manager_account_id = ${actor.managerAccountId} AND assistant = ${actor.assistant} LIMIT 1
  `) as { kind: string }[];
  if (peek[0] && (await overLimit(actor, peek[0].kind === "send" ? "sends" : "writes"))) return answer(false, 429, phrase(language, "tooMany"));

  // Claimed once: a second "yes" (or a retry) finds nothing pending.
  const claimed = (await sql`
    UPDATE assistant_actions SET status = 'running', confirmed_at = now()
    WHERE id = ${id} AND manager_account_id = ${actor.managerAccountId} AND assistant = ${actor.assistant}
      AND status = 'pending' AND expires_at > now()
    RETURNING id, action, kind, draft, say, status, result_type, result_id, account_id, sub_id, confirmed_at, undo_until
  `) as ActionRow[];
  const row = claimed[0];
  if (!row) {
    const seen = (await sql`
      SELECT status FROM assistant_actions WHERE id = ${id} AND manager_account_id = ${actor.managerAccountId} LIMIT 1
    `) as { status: string }[];
    const status = seen[0]?.status;
    if (status === "expired") return answer(false, 409, phrase(language, "expired"));
    if (status && status !== "pending") return answer(false, 409, phrase(language, "already"));
    return answer(false, 404, phrase(language, "notFound"));
  }

  const action = getAction(row.action);
  try {
    if (!action || action.kind === "read") throw new Error(`no write action "${row.action}"`);
    const done = await action.commit(row.draft ?? {}, actor);
    await sql`
      UPDATE assistant_actions
      SET status = 'done', result_type = ${done.resultType}, result_id = ${done.resultId},
          undo_until = CASE WHEN ${Boolean(action.undo)} THEN now() + make_interval(hours => ${UNDO_HOURS}) END
      WHERE id = ${row.id}
    `;
    await logIt(actor, "create", done.resultType || row.action, done.resultId || row.id, row.say, row.account_id, row.sub_id);
    return answer(true, 200, spokenLine(done.say, language), { actionId: row.id });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[assistant] ${row.action} failed:`, message);
    await sql`UPDATE assistant_actions SET status = 'failed', error = ${message.slice(0, 300)} WHERE id = ${row.id}`;
    await logIt(actor, "create", row.action, row.id, `Failed: ${row.say}`, row.account_id, row.sub_id);
    // A stop the person should hear (nothing was saved): said as it is.
    return answer(false, error instanceof SayError ? 409 : 500, error instanceof SayError ? error.message : phrase(language, "failed"));
  }
}

export async function undo(actor: Actor, actionId?: string): Promise<Answer> {
  const { language } = actor;
  const sql = getSql();
  const id = String(actionId ?? "").trim().slice(0, 40);
  // The person's own; the last one done when no id is given.
  const target = (
    id
      ? await sql`SELECT id, action, status, undo_until FROM assistant_actions WHERE id = ${id} AND manager_account_id = ${actor.managerAccountId} LIMIT 1`
      : await sql`
          SELECT id, action, status, undo_until FROM assistant_actions
          WHERE manager_account_id = ${actor.managerAccountId} AND status = 'done' AND kind <> 'read'
          ORDER BY confirmed_at DESC LIMIT 1`
  ) as { id: string; action: string; status: string; undo_until: string | null }[];
  const found = target[0];
  if (!found || found.status !== "done") return answer(false, 404, phrase(language, found?.status === "undone" ? "already" : "nothingToUndo"));
  const action = getAction(found.action);
  if (!action || action.kind === "read" || !action.undo || !found.undo_until) return answer(false, 409, phrase(language, "cantUndo"));

  const claimed = (await sql`
    UPDATE assistant_actions SET status = 'undoing'
    WHERE id = ${found.id} AND status = 'done' AND undo_until > now()
    RETURNING id, action, kind, draft, say, status, result_type, result_id, account_id, sub_id, confirmed_at, undo_until
  `) as ActionRow[];
  const row = claimed[0];
  if (!row) return answer(false, 409, phrase(language, "nothingToUndo"));

  const record: DoneRecord = { id: row.id, action: row.action, draft: row.draft ?? {}, resultType: row.result_type, resultId: row.result_id, confirmedAt: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : new Date().toISOString() };
  try {
    const result = await action.undo(record, actor);
    if (!result.ok) {
      await sql`UPDATE assistant_actions SET status = 'done', error = ${result.say.slice(0, 300)} WHERE id = ${row.id}`;
      return answer(false, 409, result.say);
    }
    await sql`UPDATE assistant_actions SET status = 'undone', undone_at = now() WHERE id = ${row.id}`;
    await logIt(actor, "update", row.result_type || row.action, row.result_id || row.id, `Undid: ${row.say}`, row.account_id, row.sub_id);
    return answer(true, 200, spokenLine(result.say, language));
  } catch (error) {
    console.error(`[assistant] undo ${row.action} failed:`, error instanceof Error ? error.message : error);
    await sql`UPDATE assistant_actions SET status = 'done' WHERE id = ${row.id}`;
    return answer(false, 500, phrase(language, "undoFailed"));
  }
}

/** The person's last few actions (not reads), spoken. */
export async function recent(actor: Actor): Promise<Answer> {
  const rows = (await getSql()`
    SELECT say, status FROM assistant_actions
    WHERE manager_account_id = ${actor.managerAccountId} AND kind <> 'read' AND status IN ('done', 'failed', 'undone')
    ORDER BY created_at DESC LIMIT 3
  `) as { say: string; status: string }[];
  if (rows.length === 0) return answer(true, 200, phrase(actor.language, "noRecent"));
  const word = (status: string) =>
    actor.language === "es" ? ({ done: "Hecho", failed: "Falló", undone: "Deshecho" } as Record<string, string>)[status] : ({ done: "Done", failed: "Failed", undone: "Undone" } as Record<string, string>)[status];
  return answer(true, 200, rows.map((r) => `${word(r.status)}: ${spokenLine(r.say, actor.language)}`).join(" "));
}
