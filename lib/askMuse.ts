// "Ask Muse" (floating Muse panel): the rules that keep it honest. Server only.
//
// How-to answers come ONLY from the staff Help page (lib/helpContent.ts):
// each question gets the list of every Help title plus the full text of the
// ~20 sections that fit the page and the question best. Muse must name the
// Help section ids it used; ids that don't exist are dropped, and a how-to
// answer with no real Help section behind it is replaced with "That's not in
// Help, so I don't know." (keepHonest). docs/ is NOT used: it holds old plans.
//
// Links and "open a page" may only go to a real staff page (pageAllowed).

import { STAFF_HELP, type HelpLanguage, type HelpSection } from "@/lib/helpContent";

/** Help sections given in full per question (the rest only as titles). */
const FULL_SECTIONS = 20;
/** Of those, up to this many are for the page the person is on. */
const PAGE_SECTIONS = 8;

/** The side-menu page a path belongs to, as Help names it ("" when none). */
const PAGE_OF: [RegExp, string[]][] = [
  [/^\/board/, ["Board"]],
  [/^\/(accounts-center|account-updates|check-ins|account-health|followups)/, ["Accounts center"]],
  [/^\/accounts/, ["Accounts", "Accounts center"]],
  [/^\/(sub-center|subcontractors|sub-schedules)/, ["Sub Center"]],
  [/^\/crew-link/, ["CW Now"]],
  [/^\/supplies/, ["Supplies"]],
  [/^\/supply-orders/, ["Supply Orders"]],
  [/^\/photos/, ["Photos"]],
  [/^\/extra-jobs/, ["Extra Jobs"]],
  [/^\/to-do/, ["To-Do"]],
  [/^\/overview/, ["Overview"]],
  [/^\/visits/, ["Visits"]],
  [/^\/sales/, ["Sales"]],
  [/^\/reports/, ["Reports"]],
  [/^\/portal-requests/, ["Portal Requests"]],
  [/^\/notifications/, ["Notifications"]],
  [/^\/(map|routes)/, ["Map"]],
  [/^\/equipment/, ["Equipment"]],
  [/^\/email-log/, ["Email log"]],
  [/^\/email-blast/, ["Email Blast"]],
  [/^\/documents/, ["Documents"]],
  [/^\/complaints/, ["Complaints"]],
  [/^\/settings/, ["Settings"]],
];

export function pageNamesOf(pathname: string): string[] {
  return PAGE_OF.find(([pattern]) => pattern.test(pathname))?.[1] ?? [];
}

/** The staff pages Muse may link to or open. Portals, logins, the TV, print and no-login links are not here. */
const STATIC_PAGES = [
  "/",
  "/board",
  "/board/archive",
  "/board/calendar",
  "/board/list",
  "/board/sub-todos",
  "/accounts",
  "/accounts/new",
  "/accounts/new-accepted",
  "/accounts-center",
  "/account-updates",
  "/account-health",
  "/activity-log",
  "/check-ins",
  "/complaints",
  "/complaints/new",
  "/crew-link",
  "/documents",
  "/email-blast",
  "/email-log",
  "/equipment",
  "/equipment/new",
  "/equipment/parts",
  "/equipment/staff",
  "/equipment/vehicles",
  "/extra-jobs",
  "/extra-jobs/new",
  "/extra-jobs/pay",
  "/followups",
  "/help",
  "/help/how-it-works",
  "/map",
  "/notifications",
  "/overview",
  "/photos",
  "/portal-requests",
  "/porter-checklist/submissions",
  "/reports",
  "/routes",
  "/sales",
  "/settings",
  "/settings/activity-log",
  "/settings/board",
  "/settings/bouncie",
  "/settings/deleted-accounts",
  "/settings/equipment-categories",
  "/settings/extra-services",
  "/settings/logs",
  "/settings/markate",
  "/settings/portal",
  "/settings/reminders",
  "/settings/site-survey",
  "/settings/team",
  "/settings/team-hub-libraries",
  "/sub-center",
  "/sub-schedules",
  "/subcontractors",
  "/supplies",
  "/supplies/new",
  "/supplies/on-the-way",
  "/supplies/stock",
  "/supply-orders",
  "/to-do",
  "/visits",
  "/visits/new",
];
const ID_PAGES = [/^\/accounts\/[A-Za-z0-9_.:-]+(\/edit)?$/, /^\/(complaints|extra-jobs|subcontractors|visits|routes|equipment|account-updates)\/[A-Za-z0-9_.:-]+$/];

/** A real staff page (an optional ?query and #help-<id> are allowed). */
export function pageAllowed(href: string): boolean {
  const match = /^(\/[A-Za-z0-9/_.:-]*)(\?[A-Za-z0-9=&_%.:-]*)?(#[A-Za-z0-9_-]+)?$/.exec(href.trim());
  if (!match) return false;
  const path = match[1].length > 1 ? match[1].replace(/\/$/, "") : match[1];
  return STATIC_PAGES.includes(path) || ID_PAGES.some((pattern) => pattern.test(path));
}

/** The list of pages for the prompt (Muse picks "open a page" targets from it). */
export const PAGE_LIST_TEXT = STATIC_PAGES.join(", ") + ", /accounts/<account id>, /complaints/<id>, /extra-jobs/<id>, /subcontractors/<id>, /help#help-<section id>";

/** Spanish question? (Help has both languages, same ids.) */
export function languageOf(text: string): HelpLanguage {
  return /[¿¡ñ]|\b(cómo|como|dónde|donde|qué|cuál|cuándo|puedo|hacer|cuenta|quiero|necesito|para|una|el|la|los|las)\b/i.test(text) && !/\b(the|how|what|where|can|my|do)\b/i.test(text) ? "es" : "en";
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/\*\*/g, "")
    .split(/[^a-z0-9áéíóúñü]+/)
    .filter((word) => word.length > 2);

const STOP = new Set(["the", "and", "how", "what", "can", "for", "you", "this", "that", "with", "where", "una", "los", "las", "para", "como", "que", "con", "por", "del"]);

/** The Help sections for this question: the page's own first, then the best word matches. */
export function pickSections(question: string, pathname: string, language: HelpLanguage): { full: HelpSection[]; all: HelpSection[] } {
  const all = STAFF_HELP[language].sections;
  const pages = pageNamesOf(pathname);
  const asked = new Set(words(question).filter((word) => !STOP.has(word)));
  const score = (section: HelpSection) => {
    let points = 0;
    for (const word of words(section.title)) if (asked.has(word)) points += 3;
    for (const word of words(`${section.page} ${section.steps.join(" ")} ${section.tip}`)) if (asked.has(word)) points += 1;
    return points;
  };
  const scored = all.map((section, index) => ({ section, index, points: score(section) }));
  const onPage = scored.filter((s) => pages.includes(s.section.page)).sort((a, b) => b.points - a.points || a.index - b.index).slice(0, PAGE_SECTIONS);
  const picked = new Set(onPage.map((s) => s.section.id));
  const rest = scored.filter((s) => !picked.has(s.section.id) && s.points > 0).sort((a, b) => b.points - a.points || a.index - b.index);
  const full = [...onPage, ...rest].slice(0, FULL_SECTIONS).map((s) => s.section);
  return { full, all };
}

export function sectionText(section: HelpSection): string {
  return [`[${section.id}] ${section.title} (page: ${section.page})`, ...section.steps.map((step, i) => `  ${i + 1}. ${step}`), `  Tip: ${section.tip}`, section.link ? `  Link: ${section.link.href}` : ""].filter(Boolean).join("\n");
}

export const DONT_KNOW = {
  en: "That's not in Help, so I don't know. Try the Help page, or ask the office.",
  es: "Eso no está en la Ayuda, así que no lo sé. Mire la página de Ayuda o pregunte a la oficina.",
};

/**
 * The checks on what Muse said: only real Help ids; a how-to answer with no
 * real Help section becomes "I don't know".
 */
export function keepHonest(input: { kind: string; reply: string; helpIds: string[]; language: HelpLanguage }): { reply: string; helpIds: string[] } {
  const known = new Set(STAFF_HELP[input.language].sections.map((section) => section.id));
  const helpIds = [...new Set(input.helpIds.filter((id) => known.has(id)))].slice(0, 4);
  if (input.kind === "howto" && helpIds.length === 0) return { reply: DONT_KNOW[input.language], helpIds: [] };
  return { reply: input.reply.trim().slice(0, 3000) || DONT_KNOW[input.language], helpIds };
}

/** A Help section's title by id (for the "From Help" buttons). */
export function helpTitle(id: string, language: HelpLanguage): string {
  return STAFF_HELP[language].sections.find((section) => section.id === id)?.title ?? id;
}
