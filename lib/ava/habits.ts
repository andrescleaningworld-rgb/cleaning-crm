// Ava notices habits (step 4; migration 117). Server only. Once a night (after
// the nightly check), for each person who used Ava enough in the last 30 days:
// a small model reads THEIR OWN questions to Ava (with day and time) and the
// kinds of changes they made through her, and may suggest up to 2 notes
// ("Greg asks for his stops first thing on Mondays: lead with them"). They go
// to the owner's Approve/Reject list (Settings -> Assistants) as source
// 'habit'. Nothing is used until the owner approves. Never from what customers
// or subs wrote; never money. Quiet before 117 or without the Claude key.

import { getSql } from "@/lib/db";
import { avaTablesReady } from "@/lib/ava/ready";
import { claude, HELPER_MODEL } from "@/lib/claude/client";
import { getNotes } from "@/lib/claude/personal";
import { getCompanyNotes } from "@/lib/claude/company-notes";
import { noMoney } from "@/lib/ava/pushes";

const MIN_QUESTIONS = 8;
const MIN_ACTIONS = 5;
const EVERY_DAYS = 7;
const MAX_PENDING = 200;
const clip = (text: unknown, max: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const SCHEMA = {
  type: "object",
  properties: { notes: { type: "array", items: { type: "object", properties: { note: { type: "string" }, why: { type: "string" } }, required: ["note", "why"], additionalProperties: false } } },
  required: ["notes"],
  additionalProperties: false,
} as const;

const SYSTEM = `You look at how ONE staff member of a cleaning company used their AI assistant, Ava, over 30 days: their own questions (with weekday and time) and the kinds of changes they made through her. Suggest at most 2 notes that would make Ava more useful to them next time.
A good note is a clear, repeated habit: what they ask for at a certain time or day, the order they like, a kind of change they make often ("On Monday mornings Greg asks for his stops first: offer them when he opens Ava on a Monday").
Not a note: anything that happened only once or twice, anything about one complaint or customer, anything quoting a customer or a sub, anything about money, anything a note already says.
Each note under 25 words, written as an instruction to Ava. "why": the pattern you saw, in a few words (e.g. "asked 6 Mondays before 9 am").
Most people have nothing clear enough: then return an empty list.`;

/** Returns how many suggestions were added. */
export async function suggestHabits(): Promise<number> {
  if (!(await avaTablesReady())) return 0;
  const client = claude();
  if (!client) return 0;
  const sql = getSql();
  const pending = (await sql`SELECT count(*)::int AS n FROM ava_suggestions WHERE status = 'pending'`) as { n: number }[];
  if ((pending[0]?.n ?? 0) >= MAX_PENDING) return 0;

  const people = (await sql`
    SELECT p.id AS person, p.name FROM (
      SELECT person_account_id AS id, max(person_name) AS name, count(*) AS n FROM ava_questions WHERE asked_at > now() - interval '30 days' GROUP BY 1
    ) p
    LEFT JOIN (
      SELECT manager_account_id AS id, count(*) AS n FROM assistant_actions WHERE assistant = 'claude' AND status = 'done' AND created_at > now() - interval '30 days' GROUP BY 1
    ) a ON a.id = p.id
    WHERE (p.n >= ${MIN_QUESTIONS} OR COALESCE(a.n, 0) >= ${MIN_ACTIONS})
      AND NOT EXISTS (SELECT 1 FROM ava_suggestions s WHERE s.person_account_id = p.id AND s.source = 'habit' AND s.created_at > now() - make_interval(days => ${EVERY_DAYS}))
    LIMIT 20
  `) as { person: string; name: string }[];

  let added = 0;
  const company = (await getCompanyNotes().catch(() => [])).map((note) => note.text);
  for (const { person, name } of people) {
    try {
      const [questions, actions, mine] = await Promise.all([
        sql`
          SELECT to_char(asked_at AT TIME ZONE 'America/New_York', 'Dy HH24:MI') AS at, asked FROM ava_questions
          WHERE person_account_id = ${person} AND asked_at > now() - interval '30 days' ORDER BY asked_at DESC LIMIT 120
        ` as unknown as Promise<{ at: string; asked: string }[]>,
        sql`
          SELECT action, count(*)::int AS n, string_agg(DISTINCT to_char(created_at AT TIME ZONE 'America/New_York', 'Dy'), ' ') AS days FROM assistant_actions
          WHERE manager_account_id = ${person} AND assistant = 'claude' AND status = 'done' AND created_at > now() - interval '30 days' GROUP BY action ORDER BY 2 DESC
        ` as unknown as Promise<{ action: string; n: number; days: string }[]>,
        getNotes({ managerAccountId: person, name, role: "manager" }).catch(() => [] as string[]),
      ]);
      const known = [...mine, ...company];
      const response = await client.messages.create({
        model: HELPER_MODEL,
        max_tokens: 600,
        system: SYSTEM,
        output_config: { format: { type: "json_schema", schema: SCHEMA } },
        messages: [
          {
            role: "user",
            content: `Person: ${clip(name, 60)}\nNotes Ava already keeps (do not repeat):\n${known.map((n) => `- ${n}`).join("\n") || "(none)"}\n\nTheir questions, newest first:\n${questions.map((q) => `${q.at}  ${clip(q.asked, 160)}`).join("\n") || "(none)"}\n\nChanges they made through Ava:\n${actions.map((a) => `${a.action}: ${a.n} times (${a.days})`).join("\n") || "(none)"}`,
          },
        ],
      });
      const block = response.content.find((item) => item.type === "text");
      const parsed = JSON.parse(block && block.type === "text" ? block.text : "{}") as { notes?: { note?: string; why?: string }[] };
      const lower = new Set(known.map((n) => n.toLowerCase()));
      for (const item of (parsed.notes ?? []).slice(0, 2)) {
        const note = clip(noMoney(String(item.note ?? "")), 200);
        if (!note || lower.has(note.toLowerCase())) continue;
        await sql`
          INSERT INTO ava_suggestions (kind, source, person_account_id, person_name, text, why)
          VALUES ('note', 'habit', ${person}, ${clip(name, 80)}, ${note}, ${clip(item.why, 200)})
        `;
        added += 1;
      }
    } catch (error) {
      console.error("[ava] habits:", error instanceof Error ? error.message : error);
    }
  }
  return added;
}
