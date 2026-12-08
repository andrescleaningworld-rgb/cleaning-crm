// "Ask Muse" (floating Muse panel): the rules that keep it honest. Server only.
//
// How-to answers come from two places, and nowhere else:
//   1. The staff Help page (lib/helpContent.ts), FIRST for step-by-step
//      answers: each question gets every Help title plus the full text of the
//      ~20 sections that fit the page and the question best.
//   2. The CRM guide for Muse (docs/muse-guide.md): what each page is for,
//      who uses it, how the parts connect, the office's words. Each question
//      gets every guide title plus the full text of the few sections that fit
//      best. Guide ids look like "guide:pin-board".
// Muse must name the ids it used; ids that don't exist are dropped, and a
// how-to answer with no real Help or guide section behind it is replaced with
// "That's not in Help, so I don't know." (keepHonest). The rest of docs/
// (old plans and specs) is NOT used.
//
// Links and "open a page" may only go to a real staff page (pageAllowed).

import { readFileSync } from "node:fs";
import path from "node:path";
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
 * The checks on what Muse said: only real Help ids and real guide ids; a
 * how-to answer with neither behind it becomes "I don't know".
 */
export function keepHonest(input: { kind: string; reply: string; helpIds: string[]; guideIds?: string[]; language: HelpLanguage }): { reply: string; helpIds: string[]; guideIds: string[] } {
  const known = new Set(STAFF_HELP[input.language].sections.map((section) => section.id));
  // Muse sometimes puts a guide id in helpIds (or the other way round): sort them by what they are.
  const named = [...input.helpIds, ...(input.guideIds ?? [])].map((id) => String(id).trim());
  const helpIds = [...new Set(named.filter((id) => known.has(id)))].slice(0, 4);
  const guideKnown = new Set(museGuide().map((section) => section.id));
  const guideIds = [...new Set(named.filter((id) => guideKnown.has(id)))].slice(0, 4);
  if (input.kind === "howto" && helpIds.length === 0 && guideIds.length === 0) return { reply: DONT_KNOW[input.language], helpIds: [], guideIds: [] };
  return { reply: input.reply.trim().slice(0, 3000) || DONT_KNOW[input.language], helpIds, guideIds };
}

/* ---------- the CRM guide for Muse (docs/muse-guide.md) ---------- */

export type GuideSection = { id: string; title: string; parent: string; text: string };

/** Guide sections given in full per question (the rest only as titles). */
const GUIDE_SECTIONS = 6;
/** A long section is cut here, so one section can't crowd out the rest. */
const GUIDE_SECTION_CHARS = 5000;

let guideCache: GuideSection[] | null = null;

const slug = (title: string) =>
  title
    .replace(/\(.*?\)/g, "")
    .replace(/^[\d.]+\s+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Splits the guide at its headings. A heading with no text of its own (only sub-headings) is not a section. */
export function parseGuide(markdown: string): GuideSection[] {
  const sections: GuideSection[] = [];
  const parents: string[] = [];
  let current: { title: string; parent: string; lines: string[] } | null = null;
  const used = new Set<string>();
  const close = () => {
    if (!current) return;
    const body = current.lines.join("\n").replace(/^\s*---\s*$/gm, "").trim();
    if (body) {
      let id = `guide:${slug(current.title) || "section"}`;
      for (let n = 2; used.has(id); n += 1) id = `guide:${slug(current.title)}-${n}`;
      used.add(id);
      sections.push({ id, title: current.title.replace(/`/g, ""), parent: current.parent, text: body.slice(0, GUIDE_SECTION_CHARS) });
    }
    current = null;
  };
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^(#{2,4})\s+(.+)$/.exec(line);
    if (heading) {
      close();
      const level = heading[1].length;
      parents.length = level - 2;
      current = { title: heading[2].trim(), parent: parents.filter(Boolean).join(" › "), lines: [] };
      parents[level - 2] = heading[2].replace(/`/g, "").trim();
      continue;
    }
    if (current) current.lines.push(line);
  }
  close();
  return sections;
}

/** The guide, read once per server. Missing file: no guide (Muse still has Help). */
export function museGuide(): GuideSection[] {
  if (guideCache) return guideCache;
  try {
    guideCache = parseGuide(readFileSync(path.join(process.cwd(), "docs", "muse-guide.md"), "utf8"));
  } catch (error) {
    console.error("[ask-muse] docs/muse-guide.md could not be read:", error instanceof Error ? error.message : error);
    guideCache = [];
  }
  return guideCache;
}

/** The guide sections for this question: the page's own first, then the best word matches. */
export function pickGuide(question: string, pathname: string): { full: GuideSection[]; all: GuideSection[] } {
  const all = museGuide();
  const asked = new Set(words(question).filter((word) => !STOP.has(word)));
  const pages = pageNamesOf(pathname).map((name) => name.toLowerCase());
  const score = (section: GuideSection) => {
    let points = 0;
    for (const word of words(section.title)) if (asked.has(word)) points += 3;
    for (const word of words(section.text)) if (asked.has(word)) points += 1;
    // The page the person is on: its section is always worth a look.
    if (pages.some((page) => section.title.toLowerCase().startsWith(page))) points += 4;
    return points;
  };
  const full = all
    .map((section, index) => ({ section, index, points: score(section) }))
    .filter((s) => s.points > 0)
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .slice(0, GUIDE_SECTIONS)
    .map((s) => s.section);
  return { full, all };
}

export function guideText(section: GuideSection): string {
  return `[${section.id}] ${section.title}${section.parent ? ` (in ${section.parent})` : ""}\n${section.text}`;
}

/** A guide section's title by id. */
export function guideTitle(id: string): string {
  return museGuide().find((section) => section.id === id)?.title ?? id;
}

/** A Help section's title by id (for the "From Help" buttons). */
export function helpTitle(id: string, language: HelpLanguage): string {
  return STAFF_HELP[language].sections.find((section) => section.id === id)?.title ?? id;
}
