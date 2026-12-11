// Ava's CRM guide (Dec 11 2026). Server only.
//
// Two sources, both kept current by hand when a feature changes (CLAUDE.md):
//   1. docs/crm-guide.md: what each page is for, who uses it, how the parts
//      connect, the data map and the office's words. Section 5 ("Looks unused
//      or half-finished") is left out: it is notes for developers.
//   2. The staff Help page (lib/helpContent.ts): step-by-step "how do I…",
//      in English and Spanish, each with the page it happens on and often a
//      link.
//
// The whole guide is too long to send with every question (it would slow
// Ava down while someone is driving), so her instructions get only the list
// of section titles (guideContents) and she reads sections with the
// search_guide tool (searchGuide): by words, or by the ids in that list.
//
// The guide holds no money figures or customer data, so managers and the
// owner read the same guide (money stays hidden from managers by their
// database login, lib/claude/readonly-db.ts).

import { readFileSync } from "node:fs";
import path from "node:path";
import { STAFF_HELP, type HelpLanguage, type HelpSection } from "@/lib/helpContent";

export type GuidePart = { id: string; title: string; parent: string; text: string };

/** Sections given in full per search. */
const MAX_HITS = 4;
/** A long section is cut here, so one section can't crowd out the rest. */
const SECTION_CHARS = 5000;
/** Headings in docs/crm-guide.md left out of Ava's guide (developer notes). */
const LEFT_OUT = /^5\.\s/;

let cache: GuidePart[] | null = null;

const slug = (title: string) =>
  title
    .replace(/\(.*?\)/g, "")
    .replace(/^[\d.]+\s+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Splits the guide at its headings (## to ####). A heading with no text of its own is not a section. */
export function parseGuide(markdown: string): GuidePart[] {
  const parts: GuidePart[] = [];
  const parents: string[] = [];
  const used = new Set<string>();
  let current: { title: string; parent: string; lines: string[] } | null = null;
  let skipping = false;
  const close = () => {
    if (!current) return;
    const body = current.lines.join("\n").replace(/^\s*---\s*$/gm, "").trim();
    if (body) {
      const base = `guide:${slug(current.title) || "section"}`;
      let id = base;
      for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
      used.add(id);
      parts.push({ id, title: current.title.replace(/`/g, ""), parent: current.parent, text: body.slice(0, SECTION_CHARS) });
    }
    current = null;
  };
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^(#{2,4})\s+(.+)$/.exec(line);
    if (heading) {
      close();
      const level = heading[1].length;
      const title = heading[2].trim();
      if (level === 2) skipping = LEFT_OUT.test(title);
      parents.length = level - 2;
      if (!skipping) current = { title, parent: parents.filter(Boolean).join(" › "), lines: [] };
      parents[level - 2] = title.replace(/`/g, "");
      continue;
    }
    if (current) current.lines.push(line);
  }
  close();
  return parts;
}

/** docs/crm-guide.md, read once per server. Missing file: Help only. */
function crmGuide(): GuidePart[] {
  if (cache) return cache;
  try {
    cache = parseGuide(readFileSync(path.join(process.cwd(), "docs", "crm-guide.md"), "utf8"));
  } catch (error) {
    console.error("[ava] docs/crm-guide.md could not be read:", error instanceof Error ? error.message : error);
    cache = [];
  }
  return cache;
}

function helpText(section: HelpSection, tipWord: string): string {
  const steps = section.steps.map((step, index) => `${index + 1}. ${step}`).join("\n");
  const link = section.link ? `\nLink: ${section.link.href} (${section.link.label})` : "";
  return `${steps}\n${tipWord}: ${section.tip}${link}`;
}

/** Help sections as guide parts, in the person's language. */
function helpParts(language: HelpLanguage): GuidePart[] {
  const help = STAFF_HELP[language];
  return help.sections.map((section) => ({
    id: `help:${section.id}`,
    title: section.title,
    parent: `Help › ${help.groups[section.group]} › ${section.page}`,
    text: helpText(section, help.tipWord),
  }));
}

export function guideParts(language: HelpLanguage): GuidePart[] {
  return [...helpParts(language), ...crmGuide()];
}

/** The table of contents for Ava's instructions: one line per section, ids first. */
export function guideContents(language: HelpLanguage): string {
  const help = helpParts(language).map((part) => `${part.id} ${part.title} (${part.parent.replace(/^Help › /, "")})`);
  const guide = crmGuide().map((part) => `${part.id} ${part.title}`);
  return `How-to steps (Help page):\n${help.join("\n")}\n\nHow the CRM works (guide):\n${guide.join("\n")}`;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2)
    // A plain ending is enough to match "schedules" to "schedule" and "photos" to "photo".
    .map((word) => (word.length > 4 ? word.replace(/(es|s)$/, "") : word));

const STOP = new Set(["the", "and", "how", "what", "can", "for", "you", "this", "that", "with", "where", "una", "los", "las", "para", "como", "que", "con", "por", "del", "do", "does", "need", "want"]);

/** What search_guide says when nothing matches (Ava's agent counts these as guide gaps). */
export const NO_MATCH = "Nothing in the guide matches. Try other words, or pick an id from the guide contents. If the guide has no answer, say so; never make up steps.";

export function partText(part: GuidePart): string {
  return `[${part.id}] ${part.title}${part.parent ? ` (in ${part.parent})` : ""}\n${part.text}`;
}

/**
 * The sections for a search: ids named exactly come first, then the best word
 * matches (a title word counts more than a word in the text).
 */
export function searchGuide(query: string, language: HelpLanguage): string {
  const all = guideParts(language);
  const named = new Set((query.match(/(?:help|guide):[a-z0-9-]+/gi) ?? []).map((id) => id.toLowerCase()));
  const asked = new Set(words(query.replace(/(?:help|guide):[a-z0-9-]+/gi, " ")).filter((word) => !STOP.has(word)));
  const score = (part: GuidePart) => {
    if (named.has(part.id)) return 1000;
    let points = 0;
    const title = new Set(words(part.title));
    for (const word of asked) if (title.has(word)) points += 3;
    const body = new Set(words(`${part.parent} ${part.text}`));
    for (const word of asked) if (body.has(word)) points += 1;
    return points;
  };
  const hits = all
    .map((part, index) => ({ part, index, points: score(part) }))
    .filter((hit) => hit.points > 0)
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .slice(0, MAX_HITS)
    .map((hit) => hit.part);
  if (hits.length === 0) return NO_MATCH;
  return hits.map(partText).join("\n\n---\n\n");
}
