// Spoken answers for voice (docs/voice-actions-plan.md, section 5): short,
// plain sentences, no tables, links, ids, markdown or emoji. Dates and times
// as words. Lists: the first 3, then "and N more". Pure functions, no I/O.
//
// The data (names, notes) stays as saved; only the few fixed words here are
// said in Spanish when the question was in Spanish.

export type Language = "en" | "es";

export const SPOKEN_ITEMS = 3;

const WORDS = {
  en: { more: (n: number) => `And ${n} more`, none: "Nothing found.", mile: "mile", miles: "miles", about: "about", underMile: "less than a mile", minutes: "minutes" },
  es: { more: (n: number) => `Y ${n} más`, none: "No encontré nada.", mile: "milla", miles: "millas", about: "unas", underMile: "menos de una milla", minutes: "minutos" },
} as const;

/** What each lookup is, said before a bare count ("Open complaints: 10."). */
const TITLES: Record<string, { en: string; es: string }> = {
  find_accounts: { en: "Accounts", es: "Cuentas" },
  account_snapshot: { en: "Account", es: "Cuenta" },
  open_complaints: { en: "Open complaints", es: "Quejas abiertas" },
  not_visited: { en: "Accounts not visited", es: "Cuentas sin visita" },
  extra_jobs: { en: "Extra jobs", es: "Trabajos extra" },
  cw_now_open: { en: "Open CW Now to-dos", es: "Tareas abiertas de CW Now" },
  pin_board: { en: "Pin Board", es: "Pin Board" },
  sales_totals: { en: "Sales", es: "Ventas" },
  visits: { en: "Visits", es: "Visitas" },
  supply_orders: { en: "Supply orders", es: "Pedidos de suministros" },
  sub_schedule: { en: "Sub schedules", es: "Horarios de subs" },
  whos_free: { en: "Who's free", es: "Quién está libre" },
  sub_info: { en: "Sub", es: "Sub" },
  cw_now_status: { en: "CW Now status", es: "Estado de CW Now" },
  new_accounts: { en: "New accounts", es: "Cuentas nuevas" },
  checkins: { en: "Check-ins", es: "Check-ins" },
  portal_requests: { en: "Portal requests", es: "Pedidos del portal" },
  at_risk: { en: "At risk accounts", es: "Cuentas en riesgo" },
};

/** "4.2 mi" → "about 4 miles"; under 1 → "less than a mile". */
function spokenMiles(value: number, language: Language): string {
  const words = WORDS[language];
  if (value < 1) return words.underMile;
  const rounded = Math.round(value);
  return `${words.about} ${rounded} ${rounded === 1 ? words.mile : words.miles}`;
}

/** "315, oldest 25 shown" and the like: the real count is the first number. */
const SHOWN = /(\d+), (?:first|oldest|newest|latest) \d+ shown/;

export function languageOf(value: unknown): Language {
  return value === "es" ? "es" : "en";
}

/** "2026-12-15" → "Tuesday, December 15" / "martes, 15 de diciembre". */
function spokenDate(iso: string, language: Language): string {
  const date = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  const thisYear = new Date().getUTCFullYear() === date.getUTCFullYear();
  return date.toLocaleDateString(language === "es" ? "es-US" : "en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(thisYear ? {} : { year: "numeric" }),
  });
}

/** "19:00" → "7 pm", "07:30" → "7:30 am". */
function spokenTime(hours: number, minutes: number): string {
  const half = hours >= 12 ? "pm" : "am";
  const twelve = hours % 12 === 0 ? 12 : hours % 12;
  return minutes ? `${twelve}:${String(minutes).padStart(2, "0")} ${half}` : `${twelve} ${half}`;
}

/** One line of lookup text, made sayable. */
export function spokenLine(text: string, language: Language = "en"): string {
  return (
    text
      // Links and ids are never said.
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/\(\s*id [^)]*\)/gi, "")
      .replace(/\bid\s+[A-Z]{2,}-[\w-]+/g, "")
      // Emoji (the CW Now ⚪🟡🟢🔴) and markdown marks.
      .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
      .replace(/[*_#`|>]/g, "")
      // Dates and times as words.
      .replace(/\b(\d{4}-\d{2}-\d{2})(?:T[\d:.]+Z?)?\b/g, (_, iso: string) => spokenDate(iso, language))
      .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_, h: string, m: string) => spokenTime(Number(h), Number(m)))
      // "4.2 mi" → "about 4 miles".
      .replace(/\b(\d+(?:\.\d+)?)\s?mi\b/g, (_, n: string) => spokenMiles(Number(n), language))
      .replace(/\b(\d+)\s?min\b/g, (_, n: string) => `${n} ${WORDS[language].minutes}`)
      // "[Open, Urgent]" → "Open, Urgent".
      .replace(/[[\]{}]/g, " ")
      // Separators become pauses.
      .replace(/\s*[·—|]\s*/g, ", ")
      .replace(/\s+/g, " ")
      .replace(/\s+([,.:;])/g, "$1")
      .replace(/,\s*,/g, ",")
      .replace(/^[\s,:-]+|[\s,:-]+$/g, "")
      .trim()
  );
}

/**
 * A lookup's text (a header line, then "- " rows) as one to three short
 * spoken sentences. The header's tool name and its notes in brackets are
 * dropped; the count of rows comes from "N, first 25 shown" when given.
 */
export function spokenLookup(tool: string, text: string, language: Language = "en"): string {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const headerRaw = lines[0] ?? "";
  const rows = lines.slice(1).filter((line) => line.startsWith("- ")).map((line) => line.slice(2));
  const extra = lines.slice(1).filter((line) => !line.startsWith("- ") && line !== "(none)" && !line.startsWith("("));
  // The real count: "N, first 25 shown"; else the count after the header's colon
  // ("at_risk …: 219, red 132"); never fewer than the rows themselves.
  const headerCount = Number(/^(\d+)\b/.exec(headerRaw.split(": ").pop() ?? "")?.[1] ?? 0);
  const total = Number(SHOWN.exec(headerRaw)?.[1] ?? Math.max(headerCount, rows.length));

  let header = headerRaw.startsWith(`${tool}:`) && lines.length === 1 ? headerRaw.slice(tool.length + 1) : headerRaw;
  header = header
    .replace(new RegExp(`^${tool}\\b`), "")
    .replace(/\([^)]*\)/g, "")
    .replace(SHOWN, "$1");
  const spokenHeader = spokenLine(header, language);
  const title = TITLES[tool]?.[language] ?? "";
  // A header that starts with its count ("10", "219, red 132") gets its title first: "Open complaints: 10".
  const parts = [title && /^\d/.test(spokenHeader) ? `${title}: ${spokenHeader.replace(/[\s,.:]+$/, "")}` : spokenHeader];
  if (rows.length === 0 && lines.length > 1 && lines.includes("(none)")) parts.push(WORDS[language].none);
  const said = rows.slice(0, SPOKEN_ITEMS).map((row) => spokenLine(row, language));
  if (said.length) parts.push(said.join(". "));
  if (total > said.length && said.length) parts.push(`${WORDS[language].more(total - said.length)}.`);
  for (const line of extra.slice(0, 1)) parts.push(spokenLine(line, language));
  return parts
    .filter(Boolean)
    .map((part) => (/[.?!]$/.test(part) ? part : `${part}.`))
    .join(" ")
    .replace(/\.\s*\./g, ".");
}
