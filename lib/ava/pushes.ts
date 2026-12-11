// Ava's pushes (step 6; migration 117 tables ava_pushes, ava_person_settings).
// Server only.
//
//   Each person's settings (Settings -> Assistants, "Ava: my brief and pushes"):
//   a morning brief time ('' = no brief), quiet hours (default 8 pm to 7 am,
//   New York time) and pushes on/off.
//
//   queuePush        every push goes through here:
//                    - pushes off: not sent (kept as 'dropped' for the record)
//                    - the same topic again within 20 hours: skipped
//                    - quiet hours: waits until they end (urgent ones too)
//                    - at most 3 a day per person; urgent ones skip the limit
//                    - never money: dollar amounts are taken out of the words
//   sendDuePushes    sends what is waiting and due (the 15-minute cron), checking
//                    quiet hours and on/off again at that moment.
//   queueMorningBriefs   each person's brief, once a day, at their time.
//   startConversations   after the nightly check: Ava starts a conversation
//                    about new problems on the person's OWN accounts (managers)
//                    or all of them (owner). One push for the non-urgent ones,
//                    one per urgent one.
//
// A push opens Ava at /claude?push=<id>: she says the push's words and offers
// suggested replies (pushReplies). Nothing is ever done without a yes there.
// Quiet before migration 117.

import { getSql } from "@/lib/db";
import { sendPush } from "@/lib/push";
import { avaTablesReady } from "@/lib/ava/ready";
import { actorFor } from "@/lib/assistant/core";
import type { Actor } from "@/lib/assistant/registry";
import { firstName, headsUp } from "@/lib/claude/personal";
import { listCleanings } from "@/lib/pg/cleanings";
import { officeDay } from "@/lib/cleanings";

export const MAX_PUSHES_PER_DAY = 3;
export const DEFAULT_SETTINGS = { briefTime: "", quietStart: "20:00", quietEnd: "07:00", pushesOn: true };
export type PersonSettings = typeof DEFAULT_SETTINGS;
/** How late a brief may still go out after its time (a cron that missed a run). */
const BRIEF_LATE_MINUTES = 120;
const SAME_TOPIC_HOURS = 20;

const clip = (text: unknown, max: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const isClock = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** No money in a push: dollar amounts out, whatever wrote the words. */
export function noMoney(text: string): string {
  return text
    .replace(/(?:US)?\$\s?\d[\d,]*(?:\.\d+)?\s*(?:k|K)?/g, "")
    .replace(/\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|d[oó]lares|USD)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
}

/** The clock in New York: the day and the minutes since midnight. */
export function nyClock(at: Date = new Date()): { day: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/** Inside quiet hours (start to end, may go past midnight). start = end: no quiet hours. */
export function inQuiet(minutes: number, quietStart: string, quietEnd: string): boolean {
  if (!isClock(quietStart) || !isClock(quietEnd)) return false;
  const start = minutesOf(quietStart);
  const end = minutesOf(quietEnd);
  if (start === end) return false;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** When the quiet hours that are on now end (now when they are not on). */
export function quietEndsAt(settings: PersonSettings, at: Date = new Date()): Date {
  const { minutes } = nyClock(at);
  if (!inQuiet(minutes, settings.quietStart, settings.quietEnd)) return at;
  const wait = (minutesOf(settings.quietEnd) - minutes + 1440) % 1440;
  const when = new Date(at.getTime() + wait * 60_000);
  when.setSeconds(0, 0);
  return when;
}

/* ---------- settings ---------- */

export async function getPersonSettings(personAccountId: string): Promise<PersonSettings> {
  if (!(await avaTablesReady())) return { ...DEFAULT_SETTINGS };
  const rows = (await getSql()`
    SELECT brief_time, quiet_start, quiet_end, pushes_on FROM ava_person_settings WHERE person_account_id = ${personAccountId} LIMIT 1
  `) as { brief_time: string; quiet_start: string; quiet_end: string; pushes_on: boolean }[];
  const row = rows[0];
  return row ? { briefTime: row.brief_time, quietStart: row.quiet_start, quietEnd: row.quiet_end, pushesOn: row.pushes_on } : { ...DEFAULT_SETTINGS };
}

export async function savePersonSettings(personAccountId: string, input: Partial<PersonSettings>): Promise<{ ok: true; settings: PersonSettings } | { ok: false; error: string }> {
  if (!(await avaTablesReady())) return { ok: false, error: "Ava's pushes aren't set up on this database yet." };
  const now = await getPersonSettings(personAccountId);
  const next: PersonSettings = {
    briefTime: input.briefTime === undefined ? now.briefTime : clip(input.briefTime, 5),
    quietStart: input.quietStart === undefined ? now.quietStart : clip(input.quietStart, 5),
    quietEnd: input.quietEnd === undefined ? now.quietEnd : clip(input.quietEnd, 5),
    pushesOn: input.pushesOn === undefined ? now.pushesOn : input.pushesOn === true,
  };
  if (next.briefTime && !isClock(next.briefTime)) return { ok: false, error: "Pick a time for the morning brief." };
  if (!isClock(next.quietStart) || !isClock(next.quietEnd)) return { ok: false, error: "Pick when quiet hours start and end." };
  await getSql()`
    INSERT INTO ava_person_settings (person_account_id, brief_time, quiet_start, quiet_end, pushes_on, updated_at)
    VALUES (${personAccountId}, ${next.briefTime}, ${next.quietStart}, ${next.quietEnd}, ${next.pushesOn}, now())
    ON CONFLICT (person_account_id) DO UPDATE SET brief_time = EXCLUDED.brief_time, quiet_start = EXCLUDED.quiet_start,
      quiet_end = EXCLUDED.quiet_end, pushes_on = EXCLUDED.pushes_on, updated_at = now()
  `;
  return { ok: true, settings: next };
}

/* ---------- queue and send ---------- */

export type PushPerson = { managerAccountId: string; staffId: string; name: string };
export type NewPush = { person: PushPerson; kind: "brief" | "start"; topic: string; title: string; body: string; urgent: boolean; findingId?: number | null };
export type Queued = { id: number | null; status: "queued" | "dropped" | "skipped"; reason: string };

export async function queuePush(push: NewPush, at: Date = new Date()): Promise<Queued> {
  if (!(await avaTablesReady())) return { id: null, status: "skipped", reason: "not set up" };
  const sql = getSql();
  const person = push.person;
  const topic = clip(push.topic, 200);
  const title = clip(noMoney(push.title), 60);
  const body = clip(noMoney(push.body), 180);
  if (!title || !body) return { id: null, status: "skipped", reason: "nothing to say" };

  const recent = (await sql`
    SELECT 1 FROM ava_pushes WHERE person_account_id = ${person.managerAccountId} AND topic = ${topic}
      AND status IN ('queued', 'sending', 'sent') AND created_at > ${at.toISOString()}::timestamptz - make_interval(hours => ${SAME_TOPIC_HOURS}) LIMIT 1
  `) as unknown[];
  if (recent.length) return { id: null, status: "skipped", reason: "already sent about this" };

  const settings = await getPersonSettings(person.managerAccountId);
  const sendAfter = quietEndsAt(settings, at);
  let status: Queued["status"] = "queued";
  let reason = sendAfter > at ? "waiting for quiet hours to end" : "";
  if (!settings.pushesOn) [status, reason] = ["dropped", "pushes are off"];
  else if (!person.staffId) [status, reason] = ["dropped", "no Staff ID to send to"];
  else if (!push.urgent) {
    const day = nyClock(sendAfter).day;
    const rows = (await sql`
      SELECT count(*)::int AS n FROM ava_pushes WHERE person_account_id = ${person.managerAccountId} AND NOT urgent AND topic NOT LIKE 'announce:%'
        AND status IN ('queued', 'sending', 'sent') AND (send_after AT TIME ZONE 'America/New_York')::date = ${day}::date
    `) as { n: number }[];
    if ((rows[0]?.n ?? 0) >= MAX_PUSHES_PER_DAY) [status, reason] = ["dropped", `daily limit (${MAX_PUSHES_PER_DAY}) reached`];
  }

  const rows = (await sql`
    INSERT INTO ava_pushes (person_account_id, staff_id, kind, topic, title, body, finding_id, urgent, status, reason, send_after)
    VALUES (${person.managerAccountId}, ${person.staffId}, ${push.kind}, ${topic}, ${title}, ${body}, ${push.findingId ?? null}, ${push.urgent}, ${status}, ${reason}, ${sendAfter.toISOString()})
    RETURNING id
  `) as { id: number | string }[];
  const id = Number(rows[0]?.id);
  await sql`UPDATE ava_pushes SET url = ${`/claude?push=${id}`} WHERE id = ${id}`;
  return { id, status, reason };
}

/** Sends what is due. Each push is claimed first, so two runs never send one twice. */
export async function sendDuePushes(limit = 40, at: Date = new Date()): Promise<{ sent: number; failed: number; waiting: number; dropped: number }> {
  const out = { sent: 0, failed: 0, waiting: 0, dropped: 0 };
  if (!(await avaTablesReady())) return out;
  const sql = getSql();
  const claimed = (await sql`
    UPDATE ava_pushes SET status = 'sending'
    WHERE id IN (SELECT id FROM ava_pushes WHERE status = 'queued' AND send_after <= ${at.toISOString()}::timestamptz ORDER BY urgent DESC, send_after LIMIT ${limit})
    RETURNING id, person_account_id, staff_id, title, body, url
  `) as { id: number | string; person_account_id: string; staff_id: string; title: string; body: string; url: string }[];
  for (const push of claimed) {
    const settings = await getPersonSettings(push.person_account_id);
    if (!settings.pushesOn) {
      await sql`UPDATE ava_pushes SET status = 'dropped', reason = 'pushes are off' WHERE id = ${push.id}`;
      out.dropped += 1;
      continue;
    }
    const until = quietEndsAt(settings, at);
    if (until > at) {
      await sql`UPDATE ava_pushes SET status = 'queued', send_after = ${until.toISOString()}, reason = 'waiting for quiet hours to end' WHERE id = ${push.id}`;
      out.waiting += 1;
      continue;
    }
    const result = await sendPush(push.staff_id, push.title, push.body, push.url, "ava-push");
    await sql`
      UPDATE ava_pushes SET status = ${result.success ? "sent" : "failed"}, reason = ${clip(result.reason ?? "", 300)}, sent_at = CASE WHEN ${result.success} THEN now() ELSE NULL END
      WHERE id = ${push.id}
    `;
    if (result.success) out.sent += 1;
    else out.failed += 1;
  }
  // A run that died after claiming: back in the queue after 30 minutes.
  await sql`UPDATE ava_pushes SET status = 'queued' WHERE status = 'sending' AND send_after < now() - interval '30 minutes' AND sent_at IS NULL`;
  return out;
}

/* ---------- who may get pushes ---------- */

/** Every person who can log in now and may use Ava (the owner always), as an Actor. */
async function avaPeople(): Promise<Actor[]> {
  const rows = (await getSql()`SELECT id FROM manager_accounts WHERE password_hash IS NOT NULL`) as { id: string }[];
  const people: Actor[] = [];
  for (const row of rows) {
    const who = await actorFor(row.id, "claude", "en", { ownerAlwaysOn: true }).catch(() => null);
    if (who && "actor" in who && who.actor.staffId) people.push(who.actor);
  }
  return people;
}

const personOfActor = (actor: Actor): PushPerson => ({ managerAccountId: actor.managerAccountId, staffId: actor.staffId, name: actor.name });

/* ---------- the morning brief ---------- */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The brief's words for one person: today's cleanings, papers, complaints, to-dos, new problems overnight. No money. */
export async function briefFor(actor: Actor, today: string = officeDay()): Promise<{ title: string; body: string }> {
  const sql = getSql();
  const owner = actor.role === "owner";
  const [heads, cleanings, overnight] = await Promise.all([
    headsUp(actor),
    listCleanings(today, today)
      .then((data) => data.cleanings.filter((c) => owner || c.manager.trim().toLowerCase() === actor.name.trim().toLowerCase()).length)
      .catch(() => 0),
    (owner
      ? sql`SELECT count(*)::int AS n FROM ava_findings WHERE resolved_at IS NULL AND first_found_at > now() - interval '24 hours'`
      : sql`SELECT count(*)::int AS n FROM ava_findings WHERE resolved_at IS NULL AND first_found_at > now() - interval '24 hours' AND ${actor.staffId} = ANY(manager_staff_ids)`
    )
      .then((rows) => Number((rows as { n: number }[])[0]?.n ?? 0))
      .catch(() => 0),
  ]);
  const parts: string[] = [];
  if (cleanings) parts.push(`${plural(cleanings, "cleaning", "cleanings")} today${owner ? "" : " on your accounts"}`);
  if (overnight) parts.push(`${plural(overnight, "new problem", "new problems")} found overnight`);
  if (heads.newComplaints) parts.push(plural(heads.newComplaints, "new complaint", "new complaints"));
  if (heads.stuckPins) parts.push(`${plural(heads.stuckPins, "paper", "papers")} stuck on your board`);
  if (heads.dueToday) parts.push(`${plural(heads.dueToday, "to-do", "to-dos")} due today`);
  return {
    title: `Good morning, ${firstName(actor)}`,
    body: parts.length ? `${parts.join(" · ")}. Tap to go over it with Ava.` : "Nothing urgent today. Tap if you want to talk it over with Ava.",
  };
}

/** Each person whose brief time has come today (and no brief yet today): one brief, queued. */
export async function queueMorningBriefs(at: Date = new Date()): Promise<number> {
  if (!(await avaTablesReady())) return 0;
  const { day, minutes } = nyClock(at);
  const rows = (await getSql()`
    SELECT s.person_account_id, s.brief_time FROM ava_person_settings s
    WHERE s.pushes_on AND s.brief_time <> ''
      AND NOT EXISTS (SELECT 1 FROM ava_pushes p WHERE p.person_account_id = s.person_account_id AND p.kind = 'brief' AND p.topic = ${`brief:${day}`})
  `) as { person_account_id: string; brief_time: string }[];
  const due = rows.filter((row) => isClock(row.brief_time) && minutes >= minutesOf(row.brief_time) && minutes < minutesOf(row.brief_time) + BRIEF_LATE_MINUTES);
  if (due.length === 0) return 0;
  const people = new Map((await avaPeople()).map((actor) => [actor.managerAccountId, actor]));
  let queued = 0;
  for (const row of due) {
    const actor = people.get(row.person_account_id);
    if (!actor) continue;
    const brief = await briefFor(actor, day);
    const result = await queuePush({ person: personOfActor(actor), kind: "brief", topic: `brief:${day}`, title: brief.title, body: brief.body, urgent: false }, at);
    if (result.status === "queued") queued += 1;
  }
  return queued;
}

/* ---------- Ava starts a conversation ---------- */

type OpenFinding = { id: number; check_key: string; subject_name: string; detail: string; manager_staff_ids: string[]; urgent: boolean };

const CHECK_PROBLEM: Record<string, string> = {
  complaints: "more complaints than usual",
  "no-visit": "no visit in 30+ days",
  supplies: "unusual supply orders",
  "sub-score": "sub score dropping",
  coi: "sub insurance expiring",
  mood: "customer mood getting worse",
};

/**
 * After a nightly run: problems first found in the last `hours` that have no
 * push yet. Each person gets their own (managers: only their accounts). The
 * no-visit list is left to the Pin Board paper (it is long and slow-moving).
 */
export async function startConversations(hours = 3, at: Date = new Date()): Promise<{ queued: number; dropped: number; firstNight?: boolean }> {
  const out = { queued: 0, dropped: 0 };
  if (!(await avaTablesReady())) return out;
  if (await firstQuietNight(at)) return { ...out, firstNight: true };
  const findings = (await getSql()`
    SELECT f.id::int AS id, f.check_key, f.subject_name, f.detail, f.manager_staff_ids, f.urgent FROM ava_findings f
    WHERE f.resolved_at IS NULL AND f.check_key <> 'no-visit' AND f.first_found_at > ${at.toISOString()}::timestamptz - make_interval(hours => ${hours})
    ORDER BY f.urgent DESC, f.first_found_at
  `) as OpenFinding[];
  if (findings.length === 0) return out;
  for (const actor of await avaPeople()) {
    const mine = findings.filter((f) => actor.role === "owner" || f.manager_staff_ids.includes(actor.staffId));
    if (mine.length === 0) continue;
    const person = personOfActor(actor);
    const count = (result: Queued) => (result.status === "queued" ? (out.queued += 1) : result.status === "dropped" ? (out.dropped += 1) : 0);
    for (const f of mine.filter((x) => x.urgent)) {
      count(await queuePush({ person, kind: "start", topic: `finding:${f.id}`, title: `Ava: urgent, ${f.subject_name}`, body: `${CHECK_PROBLEM[f.check_key] ?? "a problem"}. ${f.detail} Want to look at it?`, urgent: true, findingId: f.id }, at));
    }
    const rest = mine.filter((x) => !x.urgent);
    if (rest.length === 1) {
      const f = rest[0];
      count(await queuePush({ person, kind: "start", topic: `finding:${f.id}`, title: `Ava: ${f.subject_name}`, body: `${CHECK_PROBLEM[f.check_key] ?? "a problem"}. ${f.detail} Want to look at it?`, urgent: false, findingId: f.id }, at));
    } else if (rest.length > 1) {
      const names = rest.slice(0, 3).map((f) => `${f.subject_name} (${CHECK_PROBLEM[f.check_key] ?? "a problem"})`).join(", ");
      count(
        await queuePush(
          { person, kind: "start", topic: `findings:${rest.map((f) => f.id).join(",")}`.slice(0, 200), title: `Ava: ${rest.length} new things to look at`, body: `${names}${rest.length > 3 ? ` and ${rest.length - 3} more` : ""}. Want to go over them?`, urgent: false, findingId: rest[0].id },
          at
        )
      );
    }
  }
  return out;
}

/**
 * The first real nightly run after pushes went live records every problem it
 * finds (as always) but sends no pushes about them: they were there before
 * Ava could push. Problems first found on later nights push as usual. The
 * date of that first run is kept in feature_settings "ava-pushes-started".
 * True only for that one run.
 */
async function firstQuietNight(at: Date): Promise<boolean> {
  const rows = (await getSql()`
    INSERT INTO feature_settings (key, value, updated_by, updated_at)
    VALUES ('ava-pushes-started', ${JSON.stringify({ firstNight: at.toISOString() })}::jsonb, 'Ava', now())
    ON CONFLICT (key) DO NOTHING
    RETURNING key
  `) as unknown[];
  return rows.length > 0;
}

/* ---------- one-time announcements ---------- */

type Announcement = { id: string; at: string; title: string; body: string };

/**
 * One-time pushes from Ava to everyone with Ava access, sent once at the set
 * time (New York) by the ava-pushes cron. They skip the 3-a-day limit; quiet
 * hours and "pushes off" still hold. Late by more than 6 hours: not sent.
 */
export const ANNOUNCEMENTS: Announcement[] = [
  {
    id: "2026-12-12-upgrade",
    at: "2026-12-11T21:30:00Z", // Fri Dec 11, 4:30 PM New York (moved up from Sat 7 AM; sent once only)
    title: "Ava: upgrade is live!",
    body: "Ava upgrade is live! I'll now push you about new problems on your accounts (max 3 a day, nothing 8 PM–7 AM). Want a morning brief? Go to Settings → Assistants → 'Ava: my brief and pushes' and pick a time. You can turn pushes off there too. Say 'Thanks Ava' to end a hands-free chat.",
  },
];

const ANNOUNCE_LATE_HOURS = 6;

export async function queueAnnouncements(at: Date = new Date(), list: Announcement[] = ANNOUNCEMENTS): Promise<number> {
  const due = list.filter((a) => at.getTime() >= Date.parse(a.at) && at.getTime() < Date.parse(a.at) + ANNOUNCE_LATE_HOURS * 3600_000);
  if (due.length === 0 || !(await avaTablesReady())) return 0;
  const sql = getSql();
  const people = await avaPeople();
  let queued = 0;
  for (const a of due) {
    const topic = `announce:${a.id}`;
    for (const actor of people) {
      const done = (await sql`SELECT 1 FROM ava_pushes WHERE person_account_id = ${actor.managerAccountId} AND topic = ${topic} LIMIT 1`) as unknown[];
      if (done.length) continue;
      const settings = await getPersonSettings(actor.managerAccountId);
      const sendAfter = quietEndsAt(settings, at);
      const [status, reason] = !settings.pushesOn ? ["dropped", "pushes are off"] : !actor.staffId ? ["dropped", "no Staff ID to send to"] : ["queued", sendAfter > at ? "waiting for quiet hours to end" : ""];
      const rows = (await sql`
        INSERT INTO ava_pushes (person_account_id, staff_id, kind, topic, title, body, finding_id, urgent, status, reason, send_after)
        VALUES (${actor.managerAccountId}, ${actor.staffId}, 'start', ${topic}, ${clip(a.title, 60)}, ${clip(a.body, 400)}, NULL, false, ${status}, ${reason}, ${sendAfter.toISOString()})
        RETURNING id
      `) as { id: number | string }[];
      const id = Number(rows[0]?.id);
      await sql`UPDATE ava_pushes SET url = ${`/claude?push=${id}`} WHERE id = ${id}`;
      if (status === "queued") queued += 1;
    }
  }
  return queued;
}

/* ---------- opening a push ---------- */

export type OpenedPush = { id: number; kind: "brief" | "start"; title: string; body: string; replies: { en: string[]; es: string[] } };

/** The suggested replies under a push. Tapping one sends it to Ava like spoken words; "Not now" just closes it. */
export function pushReplies(kind: "brief" | "start", topic: string): { en: string[]; es: string[] } {
  if (kind === "brief") return { en: ["Go over my day", "What's on my board?", "New complaints", "Not now"], es: ["Repasa mi día", "¿Qué hay en mi tablero?", "Quejas nuevas", "Ahora no"] };
  if (topic.startsWith("announce:")) return { en: ["What's new?", "Not now"], es: ["¿Qué hay de nuevo?", "Ahora no"] };
  if (topic.startsWith("findings:")) return { en: ["Go over them", "Pin them to my board", "Not now"], es: ["Repásalos", "Ponlos en mi tablero", "Ahora no"] };
  return { en: ["Tell me more", "Pin it to my board", "Not now"], es: ["Cuéntame más", "Ponlo en mi tablero", "Ahora no"] };
}

/** One of the person's OWN pushes (never someone else's). */
export async function openPush(personAccountId: string, id: number): Promise<OpenedPush | null> {
  if (!Number.isSafeInteger(id) || !(await avaTablesReady())) return null;
  const rows = (await getSql()`
    SELECT id::int AS id, kind, topic, title, body FROM ava_pushes WHERE id = ${id} AND person_account_id = ${personAccountId} AND status IN ('sent', 'sending', 'queued') LIMIT 1
  `) as { id: number; kind: "brief" | "start"; topic: string; title: string; body: string }[];
  const row = rows[0];
  return row ? { id: row.id, kind: row.kind, title: row.title, body: row.body, replies: pushReplies(row.kind, row.topic) } : null;
}

export type PushLine = { title: string; body: string; status: string; reason: string; at: string; urgent: boolean };

/** The person's last pushes (Settings card). */
export async function recentPushes(personAccountId: string, limit = 8): Promise<PushLine[]> {
  if (!(await avaTablesReady())) return [];
  const rows = (await getSql()`
    SELECT title, body, status, reason, COALESCE(sent_at, send_after)::text AS at, urgent FROM ava_pushes
    WHERE person_account_id = ${personAccountId} ORDER BY created_at DESC LIMIT ${limit}
  `) as PushLine[];
  return rows;
}
