// Customer insights (Dec 11 2026). Server only. Staff only: never shown in the
// customer portal, the sub portal or on the TV.
//
// Worked out from what the CRM already has, each time it is asked (no table of
// its own): complaints, check-in answers and extra jobs of an account.
//
// NO AI READS CUSTOMER TEXT HERE. Complaint issues and extra-job descriptions
// are only matched against the fixed word lists below (English and Spanish) and
// counted; their words never go to a model, a note or Ava's instructions.
//
//   Mood (last 90 days, compared with the 90 days before):
//     check-in answer   Great +2 · OK 0 · Needs attention −3 ('up' +2, 'down' −3 from the old check-in)
//     complaint         −2, or −3 when High / Urgent; times its validity weight
//                       (Not valid counts 0, Subjective half: lib/complaintWeights.ts)
//     extra job         +1 (a customer who asks for more trusts us)
//   score ≥ 3 Happy · −2 to 2 Steady · −6 to −3 Slipping · −7 or less Unhappy.
//   Nothing in 180 days: "Quiet" (not enough to tell).
//   Getting worse (the nightly finding): 4+ points lower than the 90 days
//   before AND below 0 now.
//
//   Patterns: repeat issues (the word lists, last 90 days and 12 months), the
//   weekday most complaints come on, how fast complaints get a first answer,
//   the last 6 check-in answers and how often they answer, extra jobs in 12
//   months by kind, and kinds they order in the same season in 2+ years.
//   Money (extra-job spend in 12 months) only for the owner.

import { getSql } from "@/lib/db";
import { complaintValidityWeight } from "@/lib/complaintWeights";
import { easternToday } from "@/lib/subInsurance";
import { addDays } from "@/lib/cleanings";

export const MOOD = {
  great: 2,
  ok: 0,
  attention: -3,
  complaint: -2,
  complaintHigh: -3,
  extraJob: 1,
  happyFrom: 3,
  steadyFrom: -2,
  slippingFrom: -6,
  /** The nightly "getting worse" finding: this many points lower than the 90 days before, and below 0 now. */
  worseBy: 4,
};

export type MoodLabel = "Happy" | "Steady" | "Slipping" | "Unhappy" | "Quiet";

/* ---------- the word lists (accents are taken off before matching) ---------- */

const words = (list: string[]) => new RegExp(`\\b(${list.join("|")})\\b`);

/** Complaint themes. English and Spanish; plural forms included. */
export const THEMES: { theme: string; match: RegExp }[] = [
  { theme: "Restrooms", match: words(["restrooms?", "bathrooms?", "toilets?", "urinals?", "washrooms?", "mens room", "ladies room", "stalls?", "banos?", "sanitarios?", "inodoros?", "servicios", "excusados?", "mingitorios?"]) },
  { theme: "Trash", match: words(["trash", "garbage", "bins?", "waste", "recycling", "dumpsters?", "basura", "botes?", "cestos?", "reciclaje", "desechos", "zafacon"]) },
  { theme: "Floors", match: words(["floors?", "mop(ped|ping)?", "vacuum(ed|ing)?", "carpets?", "rugs?", "sweep(ing)?", "swept", "pisos?", "suelos?", "alfombras?", "trapear", "barrer", "aspirar", "aspiradora"]) },
  { theme: "Dusting", match: words(["dust(y|ing)?", "cobwebs?", "polvo", "telaranas?", "sacudir"]) },
  { theme: "Windows and glass", match: words(["windows?", "glass", "mirrors?", "smudges?", "ventanas?", "vidrios?", "espejos?", "cristales?"]) },
  { theme: "Kitchen and break room", match: words(["kitchens?", "break ?rooms?", "microwaves?", "fridges?", "refrigerators?", "sinks?", "dishes", "cocinas?", "comedor", "microondas", "refrigerador", "nevera", "fregadero", "lavaplatos", "platos"]) },
  { theme: "Lights", match: words(["lights?", "bulbs?", "lamps?", "luz", "luces", "focos?", "bombillas?", "lamparas?"]) },
  { theme: "Supplies", match: words(["supplies", "supply", "paper towels?", "toilet paper", "tissue", "soap", "sanitizer", "refill(ed|s)?", "suministros?", "insumos", "papel", "jabon", "toallas?", "desinfectante"]) },
  { theme: "Missed cleaning", match: words(["missed", "didnt come", "did not come", "no show", "skipped", "not cleaned", "never came", "no vinieron", "no vino", "no limpiaron", "no limpio", "faltaron", "falto"]) },
  { theme: "Doors, keys and alarm", match: words(["alarms?", "doors?", "locks?", "locked", "keys?", "left open", "unlocked", "alarma", "puertas?", "llaves?", "cerraduras?", "abierta", "abierto"]) },
  { theme: "Odor", match: words(["smells?", "smelly", "odou?rs?", "stinks?", "olor(es)?", "apesta", "huele"]) },
  { theme: "Desks and surfaces", match: words(["desks?", "tables?", "counters?", "countertops?", "surfaces?", "wipe(d)?", "escritorios?", "mesas?", "mostrador(es)?", "superficies?"]) },
];

/** Extra-job kinds. English and Spanish. */
export const JOB_KINDS: { kind: string; match: RegExp }[] = [
  { kind: "Carpet cleaning", match: words(["carpets?", "shampoo(ing)?", "extraction", "alfombras?", "champu"]) },
  { kind: "Strip and wax", match: words(["strip", "wax", "waxing", "buff(ing)?", "burnish(ing)?", "refinish", "cera", "encerado", "encerar", "pulir", "pulido"]) },
  { kind: "Windows", match: words(["windows?", "glass", "ventanas?", "vidrios?", "cristales?"]) },
  { kind: "Deep clean", match: words(["deep clean(ing)?", "top to bottom", "limpieza profunda", "profunda"]) },
  { kind: "Power washing", match: words(["power ?wash(ing)?", "pressure ?wash(ing)?", "hidrolavado", "lavado a presion", "presion"]) },
  { kind: "Post-construction", match: words(["post ?construction", "construction", "renovation", "construccion", "remodelacion", "obra"]) },
  { kind: "Upholstery", match: words(["upholstery", "chairs?", "couch(es)?", "sofas?", "tapiceria", "sillas?", "muebles"]) },
  { kind: "Tile and grout", match: words(["grout", "tiles?", "lechada", "azulejos?", "baldosas?"]) },
];

const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’']/g, "")
    .replace(/\s+/g, " ");

export function themesOf(text: string): string[] {
  const plain = normalize(text);
  return THEMES.filter((t) => t.match.test(plain)).map((t) => t.theme);
}

export function jobKindsOf(text: string): string[] {
  const plain = normalize(text);
  const kinds = JOB_KINDS.filter((k) => k.match.test(plain)).map((k) => k.kind);
  return kinds.length ? kinds : ["Other"];
}

/* ---------- the result ---------- */

export type AccountInsights = {
  accountId: string;
  accountName: string;
  managerStaffId: string;
  mood: { label: MoodLabel; score: number; before: number; trend: "better" | "worse" | "same"; why: string; worsening: boolean };
  /** Themes in the last 12 months, most first; repeat = 2+ in the last 90 days. */
  themes: { theme: string; last90: number; last365: number; repeat: boolean }[];
  /** The weekday most complaints come on (12 months, 3+ complaints, 40%+ of them), else null. */
  weekday: { day: string; share: number; of: number } | null;
  /** Average hours to the first answer on complaints with one (12 months), else null. */
  firstAnswerHours: number | null;
  checkins: { last: { answer: string; day: string }[]; sent: number; answered: number };
  extraJobs: { last12: number; kinds: { kind: string; count: number }[]; seasonal: string[]; spend12: number | null };
  complaints: { last90: number; last365: number };
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SEASONS = ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "fall", "fall", "fall", "winter"];
const SEASON_OFFER: Record<string, string> = { winter: "December", spring: "February", summer: "May", fall: "August" };

type ComplaintRow = { account_ref: string; d: string; priority: string; validity: string; issue: string; created_at: string; first_response_at: string | null };
type CheckinRow = { account_id: string; answer: string; answered_at: string | null; sent_at: string | null; status: string };
type JobRow = { account_id: string; job_date: string; description: string; customer_price: number };
type AccountRow = { id: string; name: string; manager_staff_id: string };

const round1 = (value: number) => Math.round(value * 10) / 10;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function labelOf(score: number, hasData: boolean): MoodLabel {
  if (!hasData) return "Quiet";
  if (score >= MOOD.happyFrom) return "Happy";
  if (score >= MOOD.steadyFrom) return "Steady";
  if (score >= MOOD.slippingFrom) return "Slipping";
  return "Unhappy";
}

const answerPoints = (answer: string) => (answer === "great" || answer === "up" ? MOOD.great : answer === "attention" || answer === "down" ? MOOD.attention : answer === "ok" ? MOOD.ok : 0);
const isHigh = (priority: string) => /^(high|urgent|alta|urgente)/i.test(priority.trim());

/**
 * Insights for these accounts (or every active account when ids is empty).
 * withMoney: the owner (extra-job spend); otherwise spend12 is null.
 */
export async function accountInsights(ids: string[], options: { withMoney: boolean }): Promise<Map<string, AccountInsights>> {
  const sql = getSql();
  const today = easternToday();
  const all = ids.length === 0;
  const from365 = addDays(today, -365);
  const from730 = addDays(today, -730);
  const [accounts, complaints, checkins, jobs] = await Promise.all([
    sql`
      SELECT a.id, COALESCE(NULLIF(btrim(a.account_name), ''), 'Account ' || a.id) AS name, COALESCE(m.staff_id, '') AS manager_staff_id
      FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id
      WHERE (${all} AND a.status_key = 'active' AND NOT a.is_test AND (to_jsonb(a)->>'deleted_at') IS NULL) OR a.id = ANY (${ids})
    ` as unknown as Promise<AccountRow[]>,
    sql`
      SELECT account_ref, COALESCE(complaint_date, (created_at AT TIME ZONE 'America/New_York')::date)::text AS d, COALESCE(priority, '') AS priority,
             COALESCE(complaint_validity, '') AS validity, COALESCE(issue, '') AS issue, created_at::text AS created_at,
             (to_jsonb(c)->>'first_response_at') AS first_response_at
      FROM complaints c
      WHERE account_ref IS NOT NULL AND (${all} OR account_ref = ANY (${ids})) AND NOT (status ILIKE 'merged%')
        AND COALESCE(complaint_date, (created_at AT TIME ZONE 'America/New_York')::date) > ${from365}::date
    ` as unknown as Promise<ComplaintRow[]>,
    sql`
      SELECT account_id, COALESCE(answer, '') AS answer, answered_at::text AS answered_at, sent_at::text AS sent_at, COALESCE(to_jsonb(k)->>'status', 'sent') AS status
      FROM customer_checkins k
      WHERE (${all} OR account_id = ANY (${ids})) AND COALESCE(answered_at, sent_at) > ${from365}::date
    ` as unknown as Promise<CheckinRow[]>,
    sql`
      SELECT account_id, job_date::text AS job_date, COALESCE(description, '') AS description, COALESCE(customer_price, 0)::float AS customer_price
      FROM extra_jobs j
      WHERE (${all} OR account_id = ANY (${ids})) AND (to_jsonb(j)->>'cancelled_at') IS NULL AND job_date > ${from730}::date AND job_date <= ${addDays(today, 60)}::date
    ` as unknown as Promise<JobRow[]>,
  ]);

  const group = <T,>(rows: T[], key: (row: T) => string) => {
    const map = new Map<string, T[]>();
    for (const row of rows) map.set(key(row), [...(map.get(key(row)) ?? []), row]);
    return map;
  };
  const byComplaint = group(complaints, (r) => r.account_ref);
  const byCheckin = group(checkins, (r) => r.account_id);
  const byJob = group(jobs, (r) => r.account_id);
  const from90 = addDays(today, -90);
  const from180 = addDays(today, -180);
  const inA = (day: string) => day > from90 && day <= today;
  const inB = (day: string) => day > from180 && day <= from90;

  const out = new Map<string, AccountInsights>();
  for (const account of accounts) {
    const cs = byComplaint.get(account.id) ?? [];
    const ks = byCheckin.get(account.id) ?? [];
    const js = byJob.get(account.id) ?? [];

    // Mood: the two 90-day windows.
    let a = 0;
    let b = 0;
    let hasData = false;
    const why = { complaints: 0, high: 0, attention: 0, great: 0, jobs: 0 };
    for (const c of cs) {
      const weight = complaintValidityWeight(c.validity);
      const points = (isHigh(c.priority) ? MOOD.complaintHigh : MOOD.complaint) * weight;
      if (inA(c.d)) {
        a += points;
        hasData = true;
        if (weight > 0) {
          why.complaints += 1;
          if (isHigh(c.priority)) why.high += 1;
        }
      } else if (inB(c.d)) {
        b += points;
        hasData = true;
      }
    }
    for (const k of ks) {
      if (!k.answer || !k.answered_at) continue;
      const day = k.answered_at.slice(0, 10);
      const points = answerPoints(k.answer);
      if (inA(day)) {
        a += points;
        hasData = true;
        if (points < 0) why.attention += 1;
        if (points > 0) why.great += 1;
      } else if (inB(day)) {
        b += points;
        hasData = true;
      }
    }
    for (const j of js) {
      if (inA(j.job_date)) {
        a += MOOD.extraJob;
        hasData = true;
        why.jobs += 1;
      } else if (inB(j.job_date)) {
        b += MOOD.extraJob;
        hasData = true;
      }
    }
    a = round1(a);
    b = round1(b);
    const diff = a - b;
    const trend = diff >= 3 ? "better" : diff <= -3 ? "worse" : "same";
    const parts: string[] = [];
    if (why.complaints) parts.push(`${plural(why.complaints, "complaint", "complaints")}${why.high ? ` (${why.high} High or Urgent)` : ""}`);
    if (why.attention) parts.push(`${plural(why.attention, "check-in answer", "check-in answers")} Needs attention`);
    if (why.great) parts.push(`${plural(why.great, "check-in answer", "check-in answers")} Great`);
    if (why.jobs) parts.push(plural(why.jobs, "extra job", "extra jobs"));
    const whyLine = hasData
      ? `${parts.length ? parts.join(", ") : "Nothing"} in the last 90 days${trend === "same" ? "" : `; ${trend === "worse" ? "worse" : "better"} than the 90 days before (${b} → ${a})`}.`
      : "No complaints, check-in answers or extra jobs in the last 180 days.";

    // Themes.
    const themeCount = new Map<string, { last90: number; last365: number }>();
    for (const c of cs) {
      if (complaintValidityWeight(c.validity) === 0) continue;
      for (const theme of themesOf(c.issue)) {
        const now = themeCount.get(theme) ?? { last90: 0, last365: 0 };
        now.last365 += 1;
        if (inA(c.d)) now.last90 += 1;
        themeCount.set(theme, now);
      }
    }
    const themes = [...themeCount.entries()]
      .map(([theme, n]) => ({ theme, ...n, repeat: n.last90 >= 2 }))
      .sort((x, y) => y.last90 - x.last90 || y.last365 - x.last365 || x.theme.localeCompare(y.theme));

    // Weekday.
    let weekday: AccountInsights["weekday"] = null;
    if (cs.length >= 3) {
      const counts = new Array(7).fill(0) as number[];
      for (const c of cs) counts[new Date(`${c.d}T12:00:00Z`).getUTCDay()] += 1;
      const top = counts.indexOf(Math.max(...counts));
      const share = counts[top] / cs.length;
      if (share >= 0.4) weekday = { day: DAYS[top], share: Math.round(share * 100), of: cs.length };
    }

    // First answer.
    const answered = cs.filter((c) => c.first_response_at).map((c) => (Date.parse(c.first_response_at as string) - Date.parse(c.created_at)) / 3_600_000).filter((h) => h >= 0 && h < 24 * 60);
    const firstAnswerHours = answered.length ? round1(answered.reduce((sum, h) => sum + h, 0) / answered.length) : null;

    // Check-ins.
    const sent = ks.filter((k) => k.sent_at && !/^(queued|failed|cancel)/i.test(k.status));
    const last = [...sent]
      .sort((x, y) => String(y.sent_at).localeCompare(String(x.sent_at)))
      .slice(0, 6)
      .map((k) => ({ answer: k.answer, day: String(k.answered_at ?? k.sent_at).slice(0, 10) }));

    // Extra jobs.
    const recent = js.filter((j) => j.job_date > from365 && j.job_date <= today);
    const kindCount = new Map<string, number>();
    for (const j of recent) for (const kind of jobKindsOf(j.description)) kindCount.set(kind, (kindCount.get(kind) ?? 0) + 1);
    const seasonal: string[] = [];
    const seasonYears = new Map<string, Set<string>>();
    for (const j of js.filter((x) => x.job_date <= today)) {
      const season = SEASONS[Number(j.job_date.slice(5, 7)) - 1];
      for (const kind of jobKindsOf(j.description)) {
        if (kind === "Other") continue;
        const key = `${kind}|${season}`;
        // Winter spans two calendar years: December counts with the next year.
        const year = season === "winter" && j.job_date.slice(5, 7) === "12" ? String(Number(j.job_date.slice(0, 4)) + 1) : j.job_date.slice(0, 4);
        seasonYears.set(key, (seasonYears.get(key) ?? new Set()).add(year));
      }
    }
    for (const [key, years] of seasonYears) {
      if (years.size < 2) continue;
      const [kind, season] = key.split("|");
      seasonal.push(`${kind} every ${season}: offer it in ${SEASON_OFFER[season]}.`);
    }

    out.set(account.id, {
      accountId: account.id,
      accountName: account.name,
      managerStaffId: account.manager_staff_id,
      mood: { label: labelOf(a, hasData), score: a, before: b, trend, why: whyLine, worsening: hasData && a - b <= -MOOD.worseBy && a < 0 },
      themes,
      weekday,
      firstAnswerHours,
      checkins: { last, sent: sent.length, answered: sent.filter((k) => k.answer).length },
      extraJobs: {
        last12: recent.length,
        kinds: [...kindCount.entries()].map(([kind, count]) => ({ kind, count })).sort((x, y) => y.count - x.count),
        seasonal,
        spend12: options.withMoney ? Math.round(recent.reduce((sum, j) => sum + Number(j.customer_price || 0), 0)) : null,
      },
      complaints: { last90: cs.filter((c) => inA(c.d)).length, last365: cs.length },
    });
  }
  return out;
}

/** One account's insights in a few spoken-style sentences (for Ava). */
export function insightsText(x: AccountInsights): string {
  const bits: string[] = [`${x.accountName}: mood ${x.mood.label} (score ${x.mood.score}, ${x.mood.before} the 90 days before). ${x.mood.why}`];
  const repeats = x.themes.filter((t) => t.repeat);
  if (repeats.length) bits.push(`Repeat issues in 90 days: ${repeats.map((t) => `${t.theme} ${t.last90}`).join(", ")}.`);
  else if (x.themes.length) bits.push(`Complaint topics this year: ${x.themes.slice(0, 3).map((t) => `${t.theme} ${t.last365}`).join(", ")}.`);
  if (x.weekday) bits.push(`${x.weekday.share}% of their complaints come on ${x.weekday.day}s.`);
  if (x.firstAnswerHours !== null) bits.push(`Complaints got a first answer in ${x.firstAnswerHours} hours on average.`);
  if (x.checkins.sent) bits.push(`Check-ins: answered ${x.checkins.answered} of ${x.checkins.sent}; last answers ${x.checkins.last.map((k) => k.answer || "none").join(", ")}.`);
  if (x.extraJobs.last12) bits.push(`${plural(x.extraJobs.last12, "extra job", "extra jobs")} in 12 months (${x.extraJobs.kinds.map((k) => `${k.kind} ${k.count}`).join(", ")})${x.extraJobs.spend12 !== null ? `, $${x.extraJobs.spend12}` : ""}.`);
  if (x.extraJobs.seasonal.length) bits.push(x.extraJobs.seasonal.join(" "));
  return bits.join(" ");
}

/* ---------- Ava's customer_insights tool ---------- */

/**
 * For Ava. account: a name (words) or id → that account's insights. list:
 * "worse" (mood getting worse), "unhappy" (Slipping or Unhappy now) or
 * "happy" → up to 8 accounts. A manager only gets the accounts they manage;
 * the owner gets every one (and extra-job dollars).
 */
export async function askInsights(who: { role: string; staffId: string }, input: { account?: string; list?: string }): Promise<string> {
  const owner = who.role === "owner";
  const sql = getSql();
  const account = String(input.account ?? "").trim().slice(0, 120);
  if (account) {
    const rows = (await sql`
      SELECT a.id, a.account_name, COALESCE(m.staff_id, '') AS staff_id FROM accounts a LEFT JOIN managers m ON m.id = a.manager_id
      WHERE NOT a.is_test AND (to_jsonb(a)->>'deleted_at') IS NULL AND (a.id = ${account} OR a.account_name ILIKE ${`%${account.replace(/[%_]/g, "")}%`})
      ORDER BY (a.status_key = 'active') DESC, length(a.account_name) LIMIT 5
    `) as { id: string; account_name: string; staff_id: string }[];
    if (rows.length === 0) return `No account matches "${account}".`;
    const allowed = owner ? rows : rows.filter((row) => row.staff_id && row.staff_id === who.staffId);
    if (allowed.length === 0) return "That account isn't one of theirs: managers get customer insights for their own accounts only. Say so.";
    const found = await accountInsights([allowed[0].id], { withMoney: owner });
    const one = found.get(allowed[0].id);
    const others = allowed.length > 1 ? ` (Other matches: ${allowed.slice(1).map((row) => row.account_name).join(", ")}.)` : "";
    return one ? `${insightsText(one)}${others}` : "No insights for that account.";
  }
  const list = String(input.list ?? "worse").toLowerCase();
  const all = [...(await accountInsights([], { withMoney: false })).values()].filter((x) => owner || (x.managerStaffId && x.managerStaffId === who.staffId));
  const picked =
    list === "happy"
      ? all.filter((x) => x.mood.label === "Happy").sort((a, b) => b.mood.score - a.mood.score)
      : list === "unhappy"
        ? all.filter((x) => x.mood.label === "Slipping" || x.mood.label === "Unhappy").sort((a, b) => a.mood.score - b.mood.score)
        : all.filter((x) => x.mood.worsening || x.mood.trend === "worse").sort((a, b) => a.mood.score - a.mood.before - (b.mood.score - b.mood.before));
  if (picked.length === 0) return `None of ${owner ? "the active" : "their"} accounts right now (${all.length} looked at).`;
  return `${picked.length} of ${all.length} accounts. ${picked
    .slice(0, 8)
    .map((x) => `${x.accountName} [id ${x.accountId}]: ${x.mood.label}, ${x.mood.before} → ${x.mood.score}. ${x.mood.why}`)
    .join(" | ")}`;
}
