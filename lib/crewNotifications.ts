// One email path for new CW Now (Crew Link) supply orders and problem
// reports (docs/crew-link-spec.md §7). Translates the crew's note first (SHARED TRANSLATION, docs/team-hub-spec.md §12),
// stores the English + detected language on the row, then emails info@/
// crm@ with English on top and the original below. Callers wrap this in
// waitUntil so the crew's "Send" never waits on translation or email.
import { sendInternalNotification } from "@/lib/email";
import { absoluteFileLink } from "@/lib/files";
import { translateToEnglish } from "@/lib/translate";
import { lookupAccountSummary } from "@/lib/teamHubAccountLookup";
import { formatCrewDateTime } from "@/lib/crewDateTime";
import {
  setTeamHubIssueNoteTranslation,
  setTeamHubSupplyOrderNoteTranslation,
  type TeamHubSupplyOrderLine,
} from "@/lib/teamHubDb";

// Where the order/problem came from: the name the person typed in CW Now.
// (The old Team Hub crew app, removed Dec 2026, was the other kind.)
export type CrewNotificationSource = { kind: "crew-link"; reporterName: string };

async function translateNote(note: string, save: (english: string, lang: string) => Promise<void>): Promise<string> {
  if (!note) return note;
  const translated = await translateToEnglish(note);
  if (!translated) return note;
  await save(translated.english, translated.detectedLanguage);
  return translated.english;
}

function noteLines(note: string, englishNote: string): string[] {
  if (!note) return ["No note."];
  return [`Note: ${englishNote}`, ...(englishNote !== note ? [`Original: ${note}`] : [])];
}

function sourceLines(source: CrewNotificationSource, createdAt: string): string[] {
  return ["From: CW Now", `Reported by: ${source.reporterName}`, `When: ${formatCrewDateTime(createdAt)} (Eastern)`];
}

function adminLink(origin: string, accountId: string): string {
  return `Account page (CW Now): ${origin}/accounts/${encodeURIComponent(accountId)}`;
}

export async function notifyNewSupplyOrder(input: {
  source: CrewNotificationSource;
  orderId: number;
  // The saved row's created_at — the time shown in the email.
  createdAt: string;
  accountId: string;
  note: string;
  // CW Now write-in ("Other supplies not on the list").
  otherItems?: string | null;
  lines: Pick<TeamHubSupplyOrderLine, "itemName" | "qty" | "unit">[];
  origin: string;
}): Promise<void> {
  const englishNote = await translateNote(input.note, (english, lang) =>
    setTeamHubSupplyOrderNoteTranslation(input.orderId, english, lang)
  );
  const account = await lookupAccountSummary(input.accountId);
  const accountName = account?.accountName ?? input.accountId;
  const subject = `CW Now: new supply order — ${accountName}`;

  await sendInternalNotification(subject, [
    `Account: ${accountName}`,
    ...sourceLines(input.source, input.createdAt),
    ...input.lines.map((l) => `${l.itemName} x${l.qty} ${l.unit}`),
    ...(input.otherItems ? [`Other supplies: ${input.otherItems}`] : []),
    ...noteLines(input.note, englishNote),
    adminLink(input.origin, input.accountId),
  ]);
}

export async function notifyNewProblem(input: {
  source: CrewNotificationSource;
  issueId: number;
  createdAt: string;
  accountId: string;
  category: string;
  note: string;
  photoUrls: string[];
  origin: string;
}): Promise<void> {
  const englishNote = await translateNote(input.note, (english, lang) =>
    setTeamHubIssueNoteTranslation(input.issueId, english, lang)
  );
  const account = await lookupAccountSummary(input.accountId);
  const accountName = account?.accountName ?? input.accountId;
  const subject = `CW Now: new problem reported — ${accountName}`;

  await sendInternalNotification(subject, [
    `Account: ${accountName}`,
    ...sourceLines(input.source, input.createdAt),
    `Category: ${input.category}`,
    ...noteLines(input.note, englishNote),
    // A private file's link opens after logging in to the CRM (lib/files.ts).
    input.photoUrls.length > 0 ? `Photos: ${input.photoUrls.map((url) => absoluteFileLink(input.origin, url)).join(", ")}` : "No photos.",
    adminLink(input.origin, input.accountId),
  ]);
}
