// Voice actions step 2 (docs/voice-actions-plan.md, sections 2a and 3c): the
// first write actions. Server only. Registered in lib/assistant/registry.ts;
// run only through lib/assistant/core.ts (read-back -> "yes" -> done, undo,
// Activity Log, per-person on/off, hourly limits).
//
//   log_visit           a manager visit, saved by addVisit (the Visits page's own save).
//                       Undo: the visit is marked "Not a visit" (migration 104): it counts nowhere.
//   add_cw_now_task     a CW Now to-do for the account's sub: createTask + deliverNewTask,
//                       as the office's Save and send. Their team gets a text (said in the read-back).
//                       Undo: the to-do is cancelled (cancelTask), never deleted.
//   pin                 a paper on the Pin Board (pinPaper + notifyBoardSquare, as "+ Pin something").
//                       The square's person gets a text when it is not your own square (said in the read-back).
//                       Undo: the paper is taken down.
//   pin_done            a paper marked done, as the board's Done (to-do / problem closed with it).
//                       Undo: pinned back, as the Done tray's Pin back.
//   add_account_update  a note in the account's Updates; never an email.
//                       Undo: hidden, never deleted (migration 114). Until 114 runs, it can't be undone.
//
// Same permissions as the staff pages: every one of these is open to any
// manager there, and the assistants serve only managers and the owner. No
// money, no deletes, no customer messages, no status changes of records
// except as the board's own Done / Pin back.
//
// Accounts are found by name; more than one match = ask which one, never guess.

import { after } from "next/server";
import { z } from "zod";
import { getSql } from "@/lib/db";
import { addVisit, visitsOnPostgres } from "@/lib/data/visits";
import { visitReviewReady } from "@/lib/pg/visit-review";
import { getFeatureSetting } from "@/lib/pg/feature-settings";
import { DEFAULT_VISIT_TYPES } from "@/lib/featureSettings";
import { CwNowTaskError, cancelTask, createTask, cwNowTasksReady, deliverNewTask } from "@/lib/pg/cw-now-tasks";
import { boardReady, finishPaper, isExtraJobPaper, listBoardManagers, listPapers, pinPaper } from "@/lib/pg/board";
import { notifyBoardSquare, staffContact } from "@/lib/pg/board-sms";
import { finishToDoOfPin, paperToDoId, reopenToDoOfPin } from "@/lib/pg/board-todos";
import { afterToDoDone } from "@/lib/pg/flow-todo-links";
import { finishProblemOfPin, reopenProblemOfPin } from "@/lib/pg/board-problems";
import { addAccountUpdate, hiddenUpdatesReady, hideAccountUpdate } from "@/lib/pg/account-updates";
import { rolloutOn } from "@/lib/rollout";
import { SayError } from "@/lib/assistant/say-error";
import type { Actor, Draft, WriteAction } from "@/lib/assistant/registry";
import type { Language } from "@/lib/assistant/speak";

/** true / false, also when the AI sends it as words ("true", "no", "sí"). */
const flag = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  const word = String(value ?? "").trim().toLowerCase();
  if (["true", "yes", "si", "sí", "1"].includes(word)) return true;
  if (["false", "no", "0"].includes(word)) return false;
  return undefined;
}, z.boolean().optional());

/** A dollar amount, also when sent as text ("$200", "1,200.50"). Not a number: left out. */
const amount = z.preprocess((value) => {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const text = String(value ?? "").replace(/[$,\s]/g, "");
  if (!text) return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}, z.number().optional());

/** Every write takes the same fields (each uses the ones it needs). */
export const WriteInput = z
  .object({
    accountId: z.string().max(80),
    account: z.string().max(120),
    text: z.string().max(1000),
    visitType: z.string().max(80),
    date: z.string().max(10),
    dueDate: z.string().max(10),
    square: z.string().max(80),
    paper: z.string().max(200),
    // add_complaint (lib/assistant/writes-office.ts)
    priority: z.string().max(20),
    notify: flag,
    // add_extra_job
    price: amount,
    noCharge: flag,
    inHouse: flag,
    sub: z.string().max(120),
    subPay: amount,
    soldBy: z.string().max(80),
    source: z.string().max(20),
    crew: z.string().max(200),
    // edit_account
    field: z.string().max(40),
    value: z.string().max(1000),
    mode: z.string().max(20),
    // Ask Claude only (lib/assistant/writes-claude.ts)
    complaint: z.string().max(200),
    status: z.string().max(40),
    reason: z.string().max(300),
    visit: z.string().max(80),
    order: z.string().max(200),
    task: z.string().max(200),
    to: z.string().max(120),
  })
  .partial();

export const clean = (value: unknown, max = 1000) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const es = (actor: Actor) => actor.language === "es";
export const pick = (actor: Actor, en: string, spanish: string) => (es(actor) ? spanish : en);
export const quote = (text: string) => `"${clean(text, 300).replace(/[.!?]+$/, "")}"`;
export const by = (actor: Actor) => actor.name;
export const undoneBy = (actor: Actor) => `Undone by voice (${actor.name})`;
export const UNDO_HINT = { en: "Say undo that to take it back.", es: "Di deshaz eso para quitarlo." } as const;

/* ---------- days ---------- */

export const todayNY = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
export const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`));
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** "today", "tomorrow", "Friday, December 11" (or in Spanish). */
export function dayWords(day: string, language: Language): string {
  const today = todayNY();
  if (day === today) return language === "es" ? "hoy" : "today";
  if (day === addDays(today, 1)) return language === "es" ? "mañana" : "tomorrow";
  if (day === addDays(today, -1)) return language === "es" ? "ayer" : "yesterday";
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(language === "es" ? "es-US" : "en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
}

/** "A, B or C" / "A, B o C". */
export function orList(items: string[], language: Language): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} ${language === "es" ? "o" : "or"} ${items[items.length - 1]}`;
}

/** Runs after the answer when inside a request (Vercel keeps it alive); right away otherwise (scripts). */
export async function later(job: () => Promise<void>): Promise<void> {
  try {
    after(job);
  } catch {
    await job();
  }
}

/** Where links in texts point: the request's own origin, else the production site. */
export function originOf(actor: Actor): string {
  if (actor.origin) return actor.origin;
  const production = clean(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  return production ? `https://${production}` : "http://localhost:3000";
}

/* ---------- one account by name ---------- */

export type FoundAccount = { id: string; name: string; city: string; subId: string };
type Found = { ok: true; account: FoundAccount } | { ok: false; say: string };

/** One account, by its ID or by name. More than one match: asks which one (never guesses). */
export async function findAccount(input: { accountId?: string; account?: string }, actor: Actor): Promise<Found> {
  const sql = getSql();
  const live = `(to_jsonb(a)->>'deleted_at') IS NULL AND NOT COALESCE(a.is_test, false)`;
  const id = clean(input.accountId, 80);
  type Row = { id: string; account_name: string; city: string; sub_id: string; active: boolean };
  const shape = (row: Row): FoundAccount => ({ id: row.id, name: clean(row.account_name), city: clean(row.city), subId: clean(row.sub_id) });
  const columns = `a.id, a.account_name, COALESCE(a.city, '') AS city, COALESCE(a.subcontractor_id, '') AS sub_id, lower(COALESCE(a.status, '')) LIKE 'active%' AS active`;
  if (id) {
    const rows = (await sql.query(`SELECT ${columns} FROM accounts a WHERE a.id = $1 AND ${live} LIMIT 1`, [id])) as Row[];
    if (rows[0]) return { ok: true, account: shape(rows[0]) };
  }
  // An AI sometimes puts the account's name where its id goes: when no account has that id, try it as the name.
  const name = clean(input.account, 120) || id;
  if (!name) return { ok: false, say: pick(actor, "Which account?", "¿Qué cuenta?") };
  const exact = (await sql.query(`SELECT ${columns} FROM accounts a WHERE lower(btrim(a.account_name)) = lower($1) AND ${live} ORDER BY active DESC, a.account_name LIMIT 6`, [name])) as Row[];
  const like = (part: string) => `%${part.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  let rows = exact.length > 0 ? exact : ((await sql.query(`SELECT ${columns} FROM accounts a WHERE a.account_name ILIKE $1 AND ${live} ORDER BY active DESC, a.account_name LIMIT 6`, [like(name)])) as Row[]);
  // Said without the dashes or commas ("AAMCO Ridgefield Park" for "AAMCO - Ridgefield Park"): every word of it in the name.
  const parts = name.split(/[^\p{L}\p{N}&']+/u).filter((part) => part.length > 1).slice(0, 6);
  if (rows.length === 0 && parts.length > 1) {
    const where = parts.map((_, i) => `a.account_name ILIKE $${i + 1}`).join(" AND ");
    rows = (await sql.query(`SELECT ${columns} FROM accounts a WHERE ${where} AND ${live} ORDER BY active DESC, a.account_name LIMIT 6`, parts.map(like))) as Row[];
  }
  if (rows.length === 1) return { ok: true, account: shape(rows[0]) };
  if (rows.length === 0) return { ok: false, say: pick(actor, `I can't find an account called ${name}. Say the name again.`, `No encuentro una cuenta llamada ${name}. Dime el nombre otra vez.`) };
  if (rows.length > 5) return { ok: false, say: pick(actor, `More than five accounts match ${name}. Say more of the name.`, `Más de cinco cuentas coinciden con ${name}. Dime más del nombre.`) };
  // Same names: tell them apart by town.
  const names = rows.map((row) => clean(row.account_name));
  const labels = rows.map((row, i) => (names.filter((n) => n.toLowerCase() === names[i].toLowerCase()).length > 1 && clean(row.city) ? `${names[i]} in ${clean(row.city)}` : names[i]));
  const spanishLabels = labels.map((label) => label.replace(/ in /, " en "));
  return { ok: false, say: pick(actor, `${rows.length} accounts match ${name}: ${orList(labels, "en")}. Which one?`, `${rows.length} cuentas coinciden con ${name}: ${orList(spanishLabels, "es")}. ¿Cuál?`) };
}

export const nope = (say: string): Draft => ({ ok: false, say });

/* ---------- log_visit ---------- */

async function visitTypes(): Promise<string[]> {
  const saved = await getFeatureSetting("visitTypes").catch(() => null);
  const active = saved?.active?.length ? saved.active : [...DEFAULT_VISIT_TYPES];
  return active;
}

const logVisit: WriteAction = {
  name: "log_visit",
  kind: "write",
  about: "{account, notes as text, visitType?, date?}: log a manager visit at an account (what you saw). Date defaults to today.",
  input: WriteInput,
  async prepare(input, actor) {
    if (!visitsOnPostgres()) return nope(pick(actor, "Visits can't be logged by voice here yet.", "Todavía no se pueden registrar visitas por voz aquí."));
    const found = await findAccount(input, actor);
    if (!found.ok) return nope(found.say);
    const notes = clean(input.text);
    if (!notes) return nope(pick(actor, `What did you see at ${found.account.name}?`, `¿Qué viste en ${found.account.name}?`));
    const day = clean(input.date) || todayNY();
    if (!isDay(day)) return nope(pick(actor, "Which day was the visit?", "¿Qué día fue la visita?"));
    if (day > todayNY()) return nope(pick(actor, "A visit can't be in the future. Which day was it?", "Una visita no puede ser en el futuro. ¿Qué día fue?"));
    const types = await visitTypes();
    const asked = clean(input.visitType, 80).toLowerCase();
    const type =
      (asked && (types.find((t) => t.toLowerCase() === asked) ?? types.find((t) => t.toLowerCase().includes(asked) || asked.includes(t.toLowerCase())))) ||
      types.find((t) => t === "Routine Visit") ||
      types[0] ||
      "Routine Visit";
    const account = found.account;
    return {
      ok: true,
      accountId: account.id,
      subId: account.subId,
      data: { accountId: account.id, accountName: account.name, visitDate: day, visitType: type, notes },
      say: pick(
        actor,
        `Log a ${type} at ${account.name} for ${dayWords(day, "en")}, with the note ${quote(notes)}.`,
        `Registrar una visita (${type}) en ${account.name} para ${dayWords(day, "es")}, con la nota ${quote(notes)}.`
      ),
    };
  },
  async commit(data, actor) {
    const saved = await addVisit({
      accountId: clean(data.accountId),
      accountName: clean(data.accountName),
      visitDate: clean(data.visitDate),
      visitType: clean(data.visitType),
      // The Visits form saves the manager's name here.
      completedBy: by(actor),
      condition: "",
      followUpNeeded: "",
      followUpDate: "",
      notes: clean(data.notes),
    });
    return { resultType: "visit", resultId: saved.id, say: pick(actor, `Visit logged at ${clean(data.accountName)}. ${UNDO_HINT.en}`, `Visita registrada en ${clean(data.accountName)}. ${UNDO_HINT.es}`) };
  },
  async undo(record, actor) {
    if (!(await visitReviewReady())) return { ok: false, say: pick(actor, "That visit can't be undone here. Do it on the page.", "Esa visita no se puede deshacer aquí. Hazlo en la página.") };
    // Only if nobody changed it since (an edit moves visit_updated_at), and it is still a normal visit.
    const rows = (await getSql()`
      UPDATE visits SET review_status = 'dismissed', reviewed_by = ${undoneBy(actor)}, reviewed_at = now(), review_reason = 'Undone by voice'
      WHERE visit_id = ${record.resultId} AND COALESCE(review_status, '') = ''
        AND COALESCE(visit_updated_at, now()) <= ${record.confirmedAt}::timestamptz + interval '2 minutes'
      RETURNING visit_id
    `) as unknown[];
    if (rows.length === 0) return { ok: false, say: pick(actor, "That visit was changed since. Undo it on the page.", "Esa visita cambió desde entonces. Deshazla en la página.") };
    return { ok: true, say: pick(actor, `Took back the visit at ${clean(record.draft.accountName)}. It no longer counts.`, `Quité la visita en ${clean(record.draft.accountName)}. Ya no cuenta.`) };
  },
};

/* ---------- add_cw_now_task ---------- */

const addCwNowTask: WriteAction = {
  name: "add_cw_now_task",
  // Their team is texted: counted with the sends.
  kind: "send",
  about: "{account, what needs doing as text, dueDate?}: send a CW Now to-do to the account's sub. Their team gets a text.",
  input: WriteInput,
  async prepare(input, actor) {
    if (!(await cwNowTasksReady())) return nope(pick(actor, "CW Now to-dos aren't turned on here yet.", "Las tareas de CW Now todavía no están encendidas aquí."));
    const found = await findAccount(input, actor);
    if (!found.ok) return nope(found.say);
    const account = found.account;
    const task = clean(input.text);
    if (!task) return nope(pick(actor, `What needs doing at ${account.name}?`, `¿Qué hay que hacer en ${account.name}?`));
    const due = clean(input.dueDate);
    if (due && !isDay(due)) return nope(pick(actor, "When is it due?", "¿Para cuándo es?"));
    if (due && due < todayNY()) return nope(pick(actor, "That day has passed. When is it due?", "Ese día ya pasó. ¿Para cuándo es?"));
    if (!account.subId) return nope(pick(actor, `${account.name} has no sub assigned, so there's nobody to send it to. Set the sub on the account page.`, `${account.name} no tiene sub asignado, así que no hay a quién mandarlo. Pon el sub en la página de la cuenta.`));
    const subs = (await getSql()`SELECT company_name, contact_name, phone, email FROM subcontractors WHERE id = ${account.subId} LIMIT 1`) as { company_name: string; contact_name: string; phone: string; email: string }[];
    const sub = subs[0];
    if (!sub) return nope(pick(actor, `I can't find ${account.name}'s sub. Do this one on the page.`, `No encuentro el sub de ${account.name}. Haz esta en la página.`));
    const subName = clean(sub.company_name) || clean(sub.contact_name) || "the sub";
    const texted = clean(sub.phone) !== "";
    // deliverNewTask: a text when they have a phone; with FEATURE_SUB_NOTICES, an email too.
    const emailed = rolloutOn("SUB_NOTICES") && clean(sub.email) !== "";
    const told = texted
      ? pick(actor, `Their team gets a text${emailed ? " and an email" : ""}.`, `Su equipo recibe un texto${emailed ? " y un correo" : ""}.`)
      : emailed
        ? pick(actor, "They have no phone on file, so they get an email only.", "No tienen teléfono, así que solo reciben un correo.")
        : pick(actor, "They have no phone or email on file, so nobody is told. Share it from the to-do.", "No tienen teléfono ni correo, así que nadie se entera. Compártela desde la tarea.");
    const when = due ? pick(actor, `, due ${dayWords(due, "en")}`, `, para ${dayWords(due, "es")}`) : pick(actor, ", with no due date", ", sin fecha");
    return {
      ok: true,
      accountId: account.id,
      subId: account.subId,
      data: { accountId: account.id, accountName: account.name, subId: account.subId, subName, task, dueDate: due },
      say: pick(
        actor,
        `Send ${subName} a CW Now to-do for ${account.name}: ${quote(task)}${when}. ${told}`,
        `Mandar a ${subName} una tarea de CW Now para ${account.name}: ${quote(task)}${when}. ${told}`
      ),
    };
  },
  async commit(data, actor) {
    let id: number;
    try {
      id = await createTask({
        accountId: clean(data.accountId),
        subId: clean(data.subId),
        task: clean(data.task),
        dueDate: clean(data.dueDate),
        dueTime: "",
        urgent: false,
        files: [],
        by: by(actor),
        byStaffId: actor.staffId,
      });
    } catch (error) {
      if (error instanceof CwNowTaskError) throw new SayError(error.message);
      throw error;
    }
    // The sub is told, exactly as when the office saves one.
    const origin = originOf(actor);
    await later(() => deliverNewTask(id, origin));
    return { resultType: "cw-now-task", resultId: String(id), say: pick(actor, `Sent to ${clean(data.subName)}. ${UNDO_HINT.en}`, `Enviado a ${clean(data.subName)}. ${UNDO_HINT.es}`) };
  },
  async undo(record, actor) {
    const follow = await cancelTask(Number(record.resultId), undoneBy(actor)).catch((error) => {
      if (error instanceof CwNowTaskError) return null;
      throw error;
    });
    if (!follow) return { ok: false, say: pick(actor, "That to-do is already done or cancelled.", "Esa tarea ya está hecha o cancelada.") };
    await later(follow);
    return { ok: true, say: pick(actor, `Cancelled the to-do for ${clean(record.draft.accountName)}. ${clean(record.draft.subName)} sees it cancelled.`, `Cancelé la tarea de ${clean(record.draft.accountName)}. ${clean(record.draft.subName)} la ve cancelada.`) };
  },
};

/* ---------- pin ---------- */

/** Whose square: "me" / blank = your own (else Office), "office", or a manager by name. */
async function findSquare(asked: string, actor: Actor): Promise<{ ok: true; id: string; name: string } | { ok: false; say: string }> {
  const managers = await listBoardManagers();
  const mine = managers.find((m) => m.id === actor.staffId);
  const word = clean(asked, 80).toLowerCase().replace(/[’']s$/, "").replace(/\b(square|cuadro|cuadrado)\b/g, "").trim();
  if (!word || /^(me|mine|my|my own|mi|mio|mío|yo)$/.test(word)) return mine ? { ok: true, id: mine.id, name: mine.name } : { ok: true, id: "", name: "Office" };
  if (/^(office|the office|oficina|la oficina)$/.test(word)) return { ok: true, id: "", name: "Office" };
  const full = managers.filter((m) => m.name.toLowerCase() === word);
  const first = managers.filter((m) => m.name.toLowerCase().split(/\s+/)[0] === word.split(/\s+/)[0]);
  const hits = full.length ? full : first;
  if (hits.length === 1) return { ok: true, id: hits[0].id, name: hits[0].name };
  if (hits.length > 1) return { ok: false, say: pick(actor, `Which ${asked}: ${orList(hits.map((m) => m.name), "en")}?`, `¿Cuál ${asked}: ${orList(hits.map((m) => m.name), "es")}?`) };
  return { ok: false, say: pick(actor, `${asked} has no square on the board. Whose square?`, `${asked} no tiene cuadro en el tablero. ¿En el cuadro de quién?`) };
}

const pin: WriteAction = {
  name: "pin",
  kind: "write",
  about: "{text, square? (a manager's name, 'office', or me; default me), account?}: put a paper on the Pin Board. That person gets a text when it is not your own square.",
  input: WriteInput,
  async prepare(input, actor) {
    if (!(await boardReady())) return nope(pick(actor, "The Pin Board isn't turned on here yet.", "El Pin Board todavía no está encendido aquí."));
    const text = clean(input.text, 500);
    if (!text) return nope(pick(actor, "What should the paper say?", "¿Qué debe decir el papel?"));
    let account: FoundAccount | null = null;
    if (clean(input.account) || clean(input.accountId)) {
      const found = await findAccount(input, actor);
      if (!found.ok) return nope(found.say);
      account = found.account;
    }
    const square = await findSquare(clean(input.square), actor);
    if (!square.ok) return nope(square.say);
    // Like "+ Pin something": the square's person is texted when it is not your own square and they have a phone.
    const texted = square.id !== "" && square.id !== actor.staffId && Boolean((await staffContact(square.id, { managersOnly: true }).catch(() => null))?.phone);
    const where = square.id === "" ? pick(actor, "in the Office square", "en el cuadro de la oficina") : square.id === actor.staffId ? pick(actor, "in your square", "en tu cuadro") : pick(actor, `in ${square.name}'s square`, `en el cuadro de ${square.name}`);
    const forAccount = account ? pick(actor, ` for ${account.name}`, ` para ${account.name}`) : "";
    return {
      ok: true,
      accountId: account?.id ?? "",
      data: { text, square: square.id, squareName: square.name, accountId: account?.id ?? "", accountName: account?.name ?? "" },
      say: pick(
        actor,
        `Pin ${quote(text)}${forAccount} ${where}.${texted ? ` ${square.name} gets a text.` : ""}`,
        `Poner ${quote(text)}${forAccount} ${where}.${texted ? ` ${square.name} recibe un texto.` : ""}`
      ),
    };
  },
  async commit(data, actor) {
    const square = clean(data.square);
    const text = clean(data.text, 500);
    const id = await pinPaper({ text, accountId: clean(data.accountId), accountName: clean(data.accountName), square, by: by(actor) });
    if (square) {
      const origin = originOf(actor);
      await later(() => notifyBoardSquare({ square, byStaffId: actor.staffId, paperId: id, title: text, accountName: clean(data.accountName), origin, routeContext: "assistant/pin" }));
    }
    return { resultType: "board-paper", resultId: id, say: pick(actor, `Pinned. ${UNDO_HINT.en}`, `Listo, está en el tablero. ${UNDO_HINT.es}`) };
  },
  async undo(record, actor) {
    const rows = (await getSql()`
      UPDATE handoff_items SET board_done_at = now(), board_done_by = ${undoneBy(actor)}
      WHERE kind = 'note' AND item_id = ${record.resultId} AND board_pinned_at IS NOT NULL AND board_done_at IS NULL
      RETURNING item_id
    `) as unknown[];
    if (rows.length === 0) return { ok: false, say: pick(actor, "That paper is already off the board.", "Ese papel ya no está en el tablero.") };
    return { ok: true, say: pick(actor, "Took the paper down.", "Quité el papel del tablero.") };
  },
};

/* ---------- pin_done ---------- */

const words = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !["the", "for", "and", "paper", "pin", "about", "los", "las", "del", "para", "papel"].includes(word));

const pinDone: WriteAction = {
  name: "pin_done",
  kind: "write",
  about: "{paper (words on it), account?}: mark a Pin Board paper done (it goes to the Done tray). Asks which one when more than one matches.",
  input: WriteInput,
  async prepare(input, actor) {
    if (!(await boardReady())) return nope(pick(actor, "The Pin Board isn't turned on here yet.", "El Pin Board todavía no está encendido aquí."));
    let account: FoundAccount | null = null;
    if (clean(input.account) || clean(input.accountId)) {
      const found = await findAccount(input, actor);
      if (!found.ok) return nope(found.say);
      account = found.account;
    }
    const wanted = words(clean(input.paper, 200) || clean(input.text, 200));
    if (!account && wanted.length === 0) return nope(pick(actor, "Which paper? Say the account or words on it.", "¿Qué papel? Dime la cuenta o palabras que tiene."));
    const { papers } = await listPapers();
    const seen = new Set<string>();
    const hits = papers.filter((paper) => {
      const key = `${paper.kind}:${paper.itemId}`;
      if (paper.mirror || seen.has(key)) return false;
      seen.add(key);
      if (account && paper.accountId !== account.id && paper.accountName.trim().toLowerCase() !== account.name.toLowerCase()) return false;
      if (wanted.length === 0) return true;
      const has = words(`${paper.title} ${paper.detail} ${paper.accountName} ${paper.label}`);
      return wanted.every((word) => has.some((h) => h.startsWith(word) || word.startsWith(h)));
    });
    const label = (paper: (typeof papers)[number]) => (paper.accountName && paper.title !== paper.accountName ? `${clean(paper.title, 60)} (${paper.accountName})` : clean(paper.title, 60));
    if (hits.length === 0) return nope(pick(actor, "I can't find a paper like that on the board.", "No encuentro un papel así en el tablero."));
    if (hits.length > 1) {
      const shown = hits.slice(0, 3).map(label);
      const more = hits.length > 3 ? pick(actor, `, and ${hits.length - 3} more`, `, y ${hits.length - 3} más`) : "";
      return nope(pick(actor, `${hits.length} papers match: ${orList(shown, "en")}${more}. Which one?`, `${hits.length} papeles coinciden: ${orList(shown, "es")}${more}. ¿Cuál?`));
    }
    const paper = hits[0];
    if (isExtraJobPaper(paper.kind, paper.itemId)) return nope(pick(actor, "That's an extra job. Mark it Done on its own page.", "Ese es un trabajo extra. Márcalo hecho en su página."));
    if (paper.kind === "cwnow") return nope(pick(actor, "That's a CW Now to-do. Use Mark done or Cancel on the to-do.", "Esa es una tarea de CW Now. Usa Mark done o Cancel en la tarea."));
    return {
      ok: true,
      accountId: paper.accountId,
      data: { kind: paper.kind, itemId: paper.itemId, title: clean(paper.title, 200), accountName: paper.accountName },
      say: pick(actor, `Mark ${quote(label(paper))} done and take it off the board.`, `Marcar ${quote(label(paper))} como hecho y quitarlo del tablero.`),
    };
  },
  async commit(data, actor) {
    const kind = clean(data.kind);
    const itemId = clean(data.itemId);
    // The board's own Done, in the same order (app/api/board "done").
    const stop = await finishToDoOfPin(kind, itemId);
    if (stop) throw new SayError(pick(actor, "That one is a visit to-do. Log the visit on the page so it counts.", "Esa es una tarea de visita. Registra la visita en la página para que cuente."));
    if (paperToDoId(kind, itemId)) await afterToDoDone(paperToDoId(kind, itemId), by(actor), originOf(actor));
    const stopProblem = await finishProblemOfPin(kind, itemId);
    if (stopProblem) throw new SayError(pick(actor, "The customer sees that one's status. Set it on Portal Requests.", "El cliente ve el estado de ese. Cámbialo en Portal Requests."));
    if (!(await finishPaper(kind, itemId, by(actor), true))) throw new SayError(pick(actor, "That paper isn't on the board any more.", "Ese papel ya no está en el tablero."));
    return { resultType: "board-paper", resultId: itemId, say: pick(actor, `Done, it's off the board. ${UNDO_HINT.en}`, `Hecho, ya no está en el tablero. ${UNDO_HINT.es}`) };
  },
  async undo(record, actor) {
    const kind = clean(record.draft.kind);
    const itemId = clean(record.draft.itemId);
    // Pinned back only if it is still in the Done tray as this action left it.
    const rows = (await getSql()`
      SELECT 1 FROM handoff_items WHERE kind = ${kind} AND item_id = ${itemId} AND board_done_at IS NOT NULL AND board_done_by = ${by(actor)} LIMIT 1
    `) as unknown[];
    if (rows.length === 0) return { ok: false, say: pick(actor, "That paper was changed since. Pin it back on the board.", "Ese papel cambió desde entonces. Vuélvelo a poner en el tablero.") };
    if (!(await finishPaper(kind, itemId, by(actor), false))) return { ok: false, say: pick(actor, "I couldn't pin it back. Do it on the board.", "No pude volver a ponerlo. Hazlo en el tablero.") };
    await reopenToDoOfPin(kind, itemId);
    await reopenProblemOfPin(kind, itemId);
    return { ok: true, say: pick(actor, "Pinned it back.", "Lo volví a poner en el tablero.") };
  },
};

/* ---------- add_account_update ---------- */

const addUpdate: WriteAction = {
  name: "add_account_update",
  kind: "write",
  about: "{account, the note as text}: add a note to the account's Updates. No email is sent.",
  input: WriteInput,
  async prepare(input, actor) {
    const found = await findAccount(input, actor);
    if (!found.ok) return nope(found.say);
    const account = found.account;
    const note = clean(input.text);
    if (!note) return nope(pick(actor, `What's the note for ${account.name}?`, `¿Cuál es la nota para ${account.name}?`));
    const canUndo = await hiddenUpdatesReady();
    return {
      ok: true,
      accountId: account.id,
      subId: account.subId,
      data: { accountId: account.id, accountName: account.name, note },
      say: pick(
        actor,
        `Add this note to ${account.name}'s Updates: ${quote(note)}. No email goes out.${canUndo ? "" : " This one can't be undone yet."}`,
        `Agregar esta nota a las actualizaciones de ${account.name}: ${quote(note)}. No se manda ningún correo.${canUndo ? "" : " Esta todavía no se puede deshacer."}`
      ),
    };
  },
  async commit(data, actor) {
    const saved = await addAccountUpdate({
      date: todayNY(),
      accountName: clean(data.accountName),
      accountId: clean(data.accountId),
      updateType: "Note",
      manager: by(actor),
      notes: clean(data.note),
      // Empty: no notice email (addAccountUpdate emails only real addresses typed here).
      notifyEmail: "",
    });
    const canUndo = await hiddenUpdatesReady();
    return { resultType: "account-update", resultId: saved.id, say: pick(actor, `Note added to ${clean(data.accountName)}.${canUndo ? ` ${UNDO_HINT.en}` : ""}`, `Nota agregada a ${clean(data.accountName)}.${canUndo ? ` ${UNDO_HINT.es}` : ""}`) };
  },
  async undo(record, actor) {
    if (!(await hiddenUpdatesReady())) return { ok: false, say: pick(actor, "Notes can't be undone by voice yet. Remove it on the page.", "Las notas todavía no se pueden deshacer por voz. Quítala en la página.") };
    const result = await hideAccountUpdate(record.resultId, undoneBy(actor), record.confirmedAt);
    if (result === "gone") return { ok: false, say: pick(actor, "That note is already gone.", "Esa nota ya no está.") };
    if (result === "changed") return { ok: false, say: pick(actor, "That note was changed since. Undo it on the page.", "Esa nota cambió desde entonces. Deshazla en la página.") };
    return { ok: true, say: pick(actor, `Took the note off ${clean(record.draft.accountName)}.`, `Quité la nota de ${clean(record.draft.accountName)}.`) };
  },
};

export const WRITE_ACTIONS: WriteAction[] = [logVisit, addCwNowTask, pin, pinDone, addUpdate];
