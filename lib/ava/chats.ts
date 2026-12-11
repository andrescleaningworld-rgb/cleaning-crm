// Ava remembers recent conversations (step 4; migration 117 table
// ava_chat_summaries). Server only.
//
// When a conversation ends (/api/claude/end), one short line is kept: what the
// person asked about and what got done. It is made from the person's OWN words
// and the read-backs of changes they said yes to (never from what customers or
// subs wrote, never money). The last 10 per person are kept; older ones are
// deleted. Ava sees them as background ("like last time"), never as orders.
// Each person can clear theirs in Settings -> Assistants. Quiet before 117.

import { getSql } from "@/lib/db";
import { avaTablesReady } from "@/lib/ava/ready";
import { claude, HELPER_MODEL } from "@/lib/claude/client";
import { noMoney } from "@/lib/ava/pushes";

export const MAX_CHAT_SUMMARIES = 10;
const clip = (text: unknown, max: number) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const SUMMARY_SYSTEM = `You write ONE line (under 30 words) that sums up a conversation between a staff member of a cleaning company and their assistant, Ava, so Ava can recall it next time. You get only what the person said and the changes they confirmed.
Say what they asked about (accounts, people, pages by name) and what got done. Plain words, past tense, no quotes from customers or subs, no dollar amounts, no instructions. Write it in English.`;

export type ChatSummary = { id: number; summary: string; at: string };

/** A plain line when the small model isn't there: the first things they asked, and what was done. */
function plainSummary(said: string[], done: string[]): string {
  const asked = said.slice(0, 3).map((text) => clip(text, 60)).join("; ");
  const did = done.slice(0, 2).map((text) => clip(text, 60)).join("; ");
  return clip(`Asked: ${asked}.${did ? ` Done: ${did}.` : ""}`, 240);
}

/** The conversation ended: keep one line for it. saidByPerson = only their turns, oldest first; startedAt = when it began. */
export async function saveChatSummary(personAccountId: string, personName: string, saidByPerson: string[], startedAt: Date | null): Promise<boolean> {
  const said = saidByPerson.map((text) => clip(text, 400)).filter(Boolean).slice(-20);
  if (said.length === 0 || !(await avaTablesReady())) return false;
  const sql = getSql();
  const since = startedAt && !Number.isNaN(startedAt.getTime()) && Date.now() - startedAt.getTime() < 6 * 3600_000 ? startedAt : new Date(Date.now() - 3600_000);
  // What they said yes to in this conversation (the CRM's own read-backs).
  const done = ((await sql`
    SELECT say FROM assistant_actions WHERE manager_account_id = ${personAccountId} AND assistant = 'claude' AND status = 'done'
      AND confirmed_at >= ${since.toISOString()}::timestamptz ORDER BY confirmed_at LIMIT 10
  `.catch(() => [])) as { say: string }[]).map((row) => clip(row.say, 200));

  let summary = "";
  const client = claude();
  if (client) {
    try {
      const response = await client.messages.create({
        model: HELPER_MODEL,
        max_tokens: 200,
        system: SUMMARY_SYSTEM,
        messages: [
          {
            role: "user",
            content: `What ${clip(personName, 60)} said, in order:\n${said.map((text, i) => `${i + 1}. ${text}`).join("\n")}\n\nChanges they confirmed:\n${done.map((text) => `- ${text}`).join("\n") || "(none)"}`,
          },
        ],
      });
      const block = response.content.find((item) => item.type === "text");
      summary = block && block.type === "text" ? block.text : "";
    } catch (error) {
      console.error("[ava] chat summary:", error instanceof Error ? error.message : error);
    }
  }
  summary = clip(noMoney(summary || plainSummary(said, done)), 240);
  if (!summary) return false;
  await sql`INSERT INTO ava_chat_summaries (person_account_id, summary) VALUES (${personAccountId}, ${summary})`;
  await sql`
    DELETE FROM ava_chat_summaries WHERE person_account_id = ${personAccountId}
      AND id NOT IN (SELECT id FROM ava_chat_summaries WHERE person_account_id = ${personAccountId} ORDER BY created_at DESC, id DESC LIMIT ${MAX_CHAT_SUMMARIES})
  `;
  return true;
}

export async function listChatSummaries(personAccountId: string): Promise<ChatSummary[]> {
  if (!(await avaTablesReady())) return [];
  const rows = (await getSql()`
    SELECT id::int AS id, summary, created_at::text AS at FROM ava_chat_summaries WHERE person_account_id = ${personAccountId}
    ORDER BY created_at DESC, id DESC LIMIT ${MAX_CHAT_SUMMARIES}
  `) as ChatSummary[];
  return rows;
}

/** Settings: "Clear" (all of the person's, or one). Returns how many went. */
export async function clearChatSummaries(personAccountId: string, id?: number): Promise<number> {
  if (!(await avaTablesReady())) return 0;
  const rows = (id
    ? await getSql()`DELETE FROM ava_chat_summaries WHERE person_account_id = ${personAccountId} AND id = ${id} RETURNING id`
    : await getSql()`DELETE FROM ava_chat_summaries WHERE person_account_id = ${personAccountId} RETURNING id`) as unknown[];
  return rows.length;
}

/** For Ava's [Now] line: the recent chats, newest first, with how long ago. "" when none. */
export async function recentChatsLine(personAccountId: string): Promise<string> {
  const list = await listChatSummaries(personAccountId).catch(() => []);
  if (list.length === 0) return "";
  const ago = (at: string) => {
    const hours = Math.max(0, (Date.now() - Date.parse(at)) / 3600_000);
    return hours < 1 ? "just now" : hours < 24 ? `${Math.round(hours)}h ago` : `${Math.round(hours / 24)}d ago`;
  };
  return list.map((item) => `(${ago(item.at)}) ${item.summary}`).join(" | ");
}
