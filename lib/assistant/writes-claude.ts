// Ask Claude's extra write actions (Dec 10 2026). Server only. Registered in
// lib/assistant/registry.ts as claudeOnly (Muse never sees them); run only
// through lib/assistant/core.ts like every other action: a read-back first,
// done only after the person says yes, written to the Activity Log as
// "Claude for <person>", hourly limits, per-person on/off.
//
// Each one saves with the code the page already uses (nothing new is decided here):
//
//   update_complaint    priority / status (not closing) / follow-up date / a note added,
//                       saved by editComplaint, as the complaint page's Edit -> Save
//                       (+ markFirstResponse, as there). Undo: the old values back.
//   close_complaint     closeComplaint, as the complaint page's Close, with the proof of
//                       fix it asks for (recordFix: "No photo needed" and why; a photo
//                       must be added on the page). The customer's "It's fixed" email goes
//                       only as it does from the page (portal complaint + the Settings switch);
//                       the read-back says so. Undo: the old status back (an email already
//                       sent stays sent).
//   cancel_cw_now_task  cancelTask, as the to-do's Cancel. Cannot be undone by voice.
//   edit_visit          updateManagerVisit + appendVisitEditLog, as the visit page's Edit.
//                       Notes (added, or replaced), visit type, follow-up date.
//                       Undo: the old values back, if nobody changed it since.
//   mark_supply_order   updateSupplyOrderStatus, as the Supply Orders page's Status
//                       dropdown (one of its seven words). Every item of one order.
//                       Undo: the old status back.
//   text_person         one text to a manager (the Managers list phone) or a sub (their
//                       phone), with sendSms (its safety limits, the SMS log). Never a
//                       customer. Cannot be undone.
//
// No deletes. No money.

import { getSql } from "@/lib/db";
import { closeComplaint, editComplaint, getComplaintsAppsScriptShape, type AppsScriptComplaint, type EditComplaintInput } from "@/lib/data/complaints";
import { markFirstResponse } from "@/lib/pg/complaint-response";
import { complaintRowId } from "@/lib/pg/complaint-events";
import { isResolvedStatus, needsFixProof, recordFix } from "@/lib/pg/complaint-fix";
import { sendCustomerFixedEmail } from "@/lib/complaintCustomerEmail";
import { PORTAL_COMPLAINT_REPORTED_BY } from "@/lib/pg/customer-portal";
import { getFeatureSetting } from "@/lib/pg/feature-settings";
import { CwNowTaskError, cancelTask, cwNowTasksReady } from "@/lib/pg/cw-now-tasks";
import { appendVisitEditLog, getManagerVisitById, updateManagerVisit, visitsOnPostgres, type ManagerVisitUpdateInput } from "@/lib/data/visits";
import { COUNTED_VISIT } from "@/lib/pg/visit-counted";
import { suppliesOnPostgres, updateSupplyOrderStatus } from "@/lib/data/supplies";
import { canonicalOrderStatus, ORDER_STATUSES } from "@/lib/supplyOrderStatus";
import { listBoardManagers } from "@/lib/pg/board";
import { staffContact } from "@/lib/pg/board-sms";
import { sendSms } from "@/lib/sms";
import { DEFAULT_VISIT_TYPES } from "@/lib/featureSettings";
import { SayError } from "@/lib/assistant/say-error";
import type { Actor, WriteAction } from "@/lib/assistant/registry";
import { by, clean, dayWords, findAccount, isDay, later, nope, orList, originOf, pick, quote, UNDO_HINT, WriteInput } from "@/lib/assistant/writes";

const CANT_UNDO = { en: "This one can't be undone.", es: "Esta no se puede deshacer." } as const;
const viaClaude = (actor: Actor) => `${actor.name} (Ask Claude)`;

/** Words of a phrase, for "the one about the bathroom" matching. */
const words = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !["the", "for", "and", "about", "one", "that", "with", "complaint", "order", "todo", "task"].includes(word));
const hasAll = (wanted: string[], text: string) => {
  const have = words(text);
  return wanted.every((word) => have.some((h) => h.startsWith(word) || word.startsWith(h)));
};

/* ---------- complaints ---------- */

const CLOSED = (status: string) => isResolvedStatus(status) || /^merged/i.test(status.trim());

/** One complaint: by its number, else the account's open ones matched by words. */
async function findComplaint(input: Record<string, unknown>, actor: Actor, openOnly: boolean): Promise<{ ok: true; complaint: AppsScriptComplaint } | { ok: false; say: string }> {
  const all = await getComplaintsAppsScriptShape();
  const asked = clean(input.complaint, 200);
  const number = asked.match(/\d{2,}/)?.[0] ?? "";
  if (number) {
    const hit = all.find((c) => c.id.trim() === asked) ?? all.find((c) => c.id.replace(/\D/g, "") === number) ?? all.find((c) => String(c.rowNumber) === number);
    if (hit) return { ok: true, complaint: hit };
  }
  let pool = openOnly ? all.filter((c) => !CLOSED(c.status)) : all;
  if (clean(input.account) || clean(input.accountId)) {
    const found = await findAccount(input as { account?: string; accountId?: string }, actor);
    if (!found.ok) return found;
    const account = found.account;
    pool = pool.filter((c) => c.accountId.trim() === account.id || c.accountName.trim().toLowerCase() === account.name.toLowerCase());
    if (pool.length === 0) return { ok: false, say: pick(actor, `${account.name} has no ${openOnly ? "open " : ""}complaint.`, `${account.name} no tiene queja${openOnly ? " abierta" : ""}.`) };
  } else if (!number) {
    return { ok: false, say: pick(actor, "Which complaint? Say the account or its number.", "¿Qué queja? Dime la cuenta o su número.") };
  }
  const wanted = words(number ? "" : asked);
  const hits = wanted.length ? pool.filter((c) => hasAll(wanted, `${c.description} ${c.notes}`)) : pool;
  if (hits.length === 1) return { ok: true, complaint: hits[0] };
  if (hits.length === 0) return { ok: false, say: pick(actor, "I can't find a complaint like that.", "No encuentro una queja así.") };
  const label = (c: AppsScriptComplaint) => `${clean(c.description, 50)} (${c.date || c.id})`;
  const shown = hits.slice(-3).reverse().map(label);
  return { ok: false, say: pick(actor, `${hits.length} complaints match: ${orList(shown, "en")}. Which one?`, `${hits.length} quejas coinciden: ${orList(shown, "es")}. ¿Cuál?`) };
}

/** The complaint as the edit page sends it (every field as saved, so only what we change changes). */
const asEdit = (c: AppsScriptComplaint): EditComplaintInput => ({
  rowNumber: c.rowNumber,
  id: c.id,
  accountId: c.accountId,
  accountName: c.accountName,
  complaintDate: c.date,
  issue: c.description,
  priority: c.priority,
  status: c.status,
  complaintValidity: c.complaintValidity,
  assignedTo: c.manager,
  reportedBy: c.reportedBy,
  followUpDate: c.followUpDate,
  notes: c.notes,
  resolution: c.resolution,
});

const STATUSES = ["Open", "In Progress", "Pending", "Needs Attention"];
const PRIORITIES = ["Low", "Medium", "High", "Urgent"];
const oneOf = (list: string[], asked: string) => list.find((item) => item.toLowerCase() === clean(asked, 40).toLowerCase()) ?? "";
const notesWith = (notes: string, note: string, actor: Actor) => {
  const day = new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", month: "numeric", day: "numeric" });
  const line = `${day} ${actor.name}: ${note}`;
  return notes.trim() ? `${notes.trim()}\n${line}` : line;
};

const updateComplaint: WriteAction = {
  name: "update_complaint",
  kind: "write",
  claudeOnly: true,
  about: "{complaint (its number or words from it), account?, priority?, status? (Open / In Progress / Pending / Needs Attention), dueDate? (follow-up date), text? (a note to add)}: change an open complaint. To close one use close_complaint.",
  input: WriteInput,
  async prepare(input, actor) {
    const found = await findComplaint(input, actor, true);
    if (!found.ok) return nope(found.say);
    const c = found.complaint;
    const changes: string[] = [];
    const next = asEdit(c);
    if (clean(input.priority)) {
      const priority = oneOf(PRIORITIES, clean(input.priority));
      if (!priority) return nope(pick(actor, "What priority: low, medium, high or urgent?", "¿Qué prioridad: baja, media, alta o urgente?"));
      if (priority !== c.priority) changes.push(pick(actor, `priority ${c.priority || "none"} to ${priority}`, `prioridad de ${c.priority || "ninguna"} a ${priority}`));
      next.priority = priority;
    }
    if (clean(input.status)) {
      if (isResolvedStatus(input.status)) return nope(pick(actor, "To close it, I need how it was fixed. Ask me to close it.", "Para cerrarla necesito cómo se arregló. Pídeme cerrarla."));
      const status = oneOf(STATUSES, clean(input.status));
      if (!status) return nope(pick(actor, "Which status: open, in progress, pending or needs attention?", "¿Qué estado: open, in progress, pending o needs attention?"));
      if (status !== c.status) changes.push(pick(actor, `status ${c.status || "none"} to ${status}`, `estado de ${c.status || "ninguno"} a ${status}`));
      next.status = status;
    }
    const due = clean(input.dueDate);
    if (due) {
      if (!isDay(due)) return nope(pick(actor, "Which follow-up day?", "¿Qué día de seguimiento?"));
      changes.push(pick(actor, `follow-up date ${dayWords(due, "en")}`, `seguimiento ${dayWords(due, "es")}`));
      next.followUpDate = due;
    }
    const note = clean(input.text);
    if (note) {
      changes.push(pick(actor, `add the note ${quote(note)}`, `agregar la nota ${quote(note)}`));
      next.notes = notesWith(c.notes, note, actor);
    }
    if (changes.length === 0) return nope(pick(actor, "What should change on that complaint?", "¿Qué cambio en esa queja?"));
    return {
      ok: true,
      accountId: c.accountId,
      data: { before: asEdit(c), after: next, accountName: c.accountName, label: clean(c.description, 60) },
      say: pick(actor, `On the ${c.accountName} complaint ${quote(clean(c.description, 60))}: ${changes.join(", ")}. Nothing is sent to anyone.`, `En la queja de ${c.accountName} ${quote(clean(c.description, 60))}: ${changes.join(", ")}. No se manda nada a nadie.`),
    };
  },
  async commit(data, actor) {
    const after = data.after as EditComplaintInput;
    const edited = await editComplaint(after);
    if (edited.changes.some((change) => change.label === "Status" || change.label === "Notes")) await markFirstResponse(String(edited.rowNumber), actor.name);
    return { resultType: "complaint", resultId: edited.id || String(edited.rowNumber), say: pick(actor, `Complaint updated. ${UNDO_HINT.en}`, `Queja actualizada. ${UNDO_HINT.es}`) };
  },
  async undo(record, actor) {
    const before = record.draft.before as EditComplaintInput;
    const after = record.draft.after as EditComplaintInput;
    const now = (await getComplaintsAppsScriptShape()).find((c) => c.id === before.id || c.rowNumber === before.rowNumber);
    if (!now || now.priority !== after.priority || now.status !== after.status || now.notes.trim() !== after.notes.trim()) return { ok: false, say: pick(actor, "That complaint was changed since. Fix it on the page.", "Esa queja cambió desde entonces. Arréglala en la página.") };
    await editComplaint({ ...asEdit(now), priority: before.priority, status: before.status, followUpDate: before.followUpDate, notes: before.notes });
    return { ok: true, say: pick(actor, "Put the complaint back as it was.", "Dejé la queja como estaba.") };
  },
};

const closeComplaintAction: WriteAction = {
  name: "close_complaint",
  kind: "write",
  claudeOnly: true,
  about: "{complaint (number or words), account?, text (how it was fixed), reason? (why no after photo is needed, when there is no photo), status? (Closed or Resolved; default Closed)}: close an open complaint.",
  input: WriteInput,
  async prepare(input, actor) {
    const found = await findComplaint(input, actor, true);
    if (!found.ok) return nope(found.say);
    const c = found.complaint;
    const resolution = clean(input.text);
    if (!resolution) return nope(pick(actor, "How was it fixed?", "¿Cómo se arregló?"));
    const status = /^resolved/i.test(clean(input.status)) ? "Resolved" : "Closed";
    const rowId = await complaintRowId(c.id || String(c.rowNumber));
    const reason = clean(input.reason, 300);
    const needsProof = rowId !== null && (await needsFixProof(rowId));
    if (needsProof && !reason) {
      return nope(pick(actor, "It needs an after photo, which you add on the complaint page. If no photo is needed, tell me why.", "Necesita una foto de después, que se agrega en la página de la queja. Si no hace falta foto, dime por qué."));
    }
    const customerEmail = (await getFeatureSetting("customerComplaintLoop")).on && c.reportedBy.trim() === PORTAL_COMPLAINT_REPORTED_BY;
    return {
      ok: true,
      accountId: c.accountId,
      data: { rowNumber: c.rowNumber, id: c.id, rowId, status, resolution, reason: needsProof ? reason : "", before: c.status, accountName: c.accountName },
      say: pick(
        actor,
        `Close the ${c.accountName} complaint ${quote(clean(c.description, 60))} as ${status}, fixed: ${quote(resolution)}.${needsProof ? ` No photo needed: ${quote(reason)}.` : ""} ${customerEmail ? "The customer gets the “It's fixed” email." : "Nothing is sent to the customer."}`,
        `Cerrar la queja de ${c.accountName} ${quote(clean(c.description, 60))} como ${status}, arreglo: ${quote(resolution)}.${needsProof ? ` Sin foto: ${quote(reason)}.` : ""} ${customerEmail ? "El cliente recibe el correo de que está arreglado." : "No se manda nada al cliente."}`
      ),
    };
  },
  async commit(data, actor) {
    const closed = await closeComplaint({ rowNumber: Number(data.rowNumber), id: clean(data.id), status: clean(data.status), resolution: clean(data.resolution) });
    await markFirstResponse(String(closed.rowNumber), actor.name);
    const rowId = typeof data.rowId === "number" ? data.rowId : null;
    if (rowId !== null) {
      if (clean(data.reason)) await recordFix({ rowId, photos: [], noPhotoReason: clean(data.reason), by: by(actor) });
      const origin = originOf(actor);
      await later(async () => {
        await sendCustomerFixedEmail(rowId, origin).catch((error) => console.error("[assistant close_complaint] customer email:", error instanceof Error ? error.message : error));
      });
    }
    return { resultType: "complaint", resultId: clean(data.id) || String(closed.rowNumber), say: pick(actor, `Complaint closed. ${UNDO_HINT.en}`, `Queja cerrada. ${UNDO_HINT.es}`) };
  },
  async undo(record, actor) {
    const now = (await getComplaintsAppsScriptShape()).find((c) => c.id === clean(record.draft.id) || c.rowNumber === Number(record.draft.rowNumber));
    if (!now || now.status !== clean(record.draft.status)) return { ok: false, say: pick(actor, "That complaint was changed since. Fix it on the page.", "Esa queja cambió desde entonces. Arréglala en la página.") };
    await editComplaint({ ...asEdit(now), status: clean(record.draft.before) || "Open" });
    return { ok: true, say: pick(actor, "The complaint is open again. An email already sent stays sent.", "La queja está abierta otra vez. Un correo ya enviado no se puede quitar.") };
  },
};

/* ---------- cancel_cw_now_task ---------- */

const cancelCwNowTask: WriteAction = {
  name: "cancel_cw_now_task",
  kind: "write",
  claudeOnly: true,
  about: "{account, task? (words from the to-do, or its number)}: cancel an open CW Now to-do. The sub sees it cancelled. Cannot be undone.",
  input: WriteInput,
  async prepare(input, actor) {
    if (!(await cwNowTasksReady())) return nope(pick(actor, "CW Now to-dos aren't turned on here yet.", "Las tareas de CW Now todavía no están encendidas aquí."));
    const asked = clean(input.task, 200) || clean(input.text, 200);
    const number = Number(asked.match(/^\#?(\d+)$/)?.[1] ?? NaN);
    type Row = { id: number; task: string; account_name: string; sub_name: string; due_date: string | null };
    let rows: Row[] = [];
    if (Number.isInteger(number)) {
      rows = (await getSql()`SELECT id, task, account_name, sub_name, due_date::text AS due_date FROM cw_now_tasks WHERE id = ${number} AND status NOT IN ('done', 'cancelled')`) as Row[];
    } else {
      const found = await findAccount(input, actor);
      if (!found.ok) return nope(found.say);
      const open = (await getSql()`SELECT id, task, account_name, sub_name, due_date::text AS due_date FROM cw_now_tasks WHERE account_id = ${found.account.id} AND status NOT IN ('done', 'cancelled') ORDER BY created_at DESC LIMIT 20`) as Row[];
      const wanted = words(asked);
      rows = wanted.length ? open.filter((row) => hasAll(wanted, row.task)) : open;
      if (open.length === 0) return nope(pick(actor, `${found.account.name} has no open CW Now to-do.`, `${found.account.name} no tiene tareas de CW Now abiertas.`));
    }
    if (rows.length === 0) return nope(pick(actor, "I can't find an open to-do like that.", "No encuentro una tarea abierta así."));
    if (rows.length > 1) return nope(pick(actor, `${rows.length} to-dos match: ${orList(rows.slice(0, 3).map((r) => quote(clean(r.task, 50))), "en")}. Which one?`, `${rows.length} tareas coinciden: ${orList(rows.slice(0, 3).map((r) => quote(clean(r.task, 50))), "es")}. ¿Cuál?`));
    const row = rows[0];
    return {
      ok: true,
      data: { id: row.id, task: clean(row.task, 200), accountName: clean(row.account_name), subName: clean(row.sub_name) },
      say: pick(actor, `Cancel the CW Now to-do ${quote(clean(row.task, 80))} at ${clean(row.account_name)}. ${clean(row.sub_name) || "The sub"} sees it cancelled. ${CANT_UNDO.en}`, `Cancelar la tarea de CW Now ${quote(clean(row.task, 80))} en ${clean(row.account_name)}. ${clean(row.sub_name) || "El sub"} la ve cancelada. ${CANT_UNDO.es}`),
    };
  },
  async commit(data, actor) {
    let follow: (() => Promise<void>) | null;
    try {
      follow = await cancelTask(Number(data.id), by(actor));
    } catch (error) {
      if (error instanceof CwNowTaskError) throw new SayError(error.message);
      throw error;
    }
    if (!follow) throw new SayError(pick(actor, "That to-do is already done or cancelled.", "Esa tarea ya está hecha o cancelada."));
    await later(follow);
    return { resultType: "cw-now-task", resultId: String(data.id), say: pick(actor, `Cancelled the to-do at ${clean(data.accountName)}.`, `Cancelé la tarea en ${clean(data.accountName)}.`) };
  },
};

/* ---------- edit_visit ---------- */

const editVisit: WriteAction = {
  name: "edit_visit",
  kind: "write",
  claudeOnly: true,
  about: "{account, date? (which visit; default the latest), visit? (its VISIT- id), text? (notes), mode? (add or replace notes; default add), visitType?, dueDate? (follow-up date)}: change a logged manager visit.",
  input: WriteInput,
  async prepare(input, actor) {
    if (!visitsOnPostgres()) return nope(pick(actor, "Visits can't be changed here by voice yet.", "Todavía no se pueden cambiar visitas por voz aquí."));
    let visitId = clean(input.visit, 80);
    if (!/^VISIT-/i.test(visitId)) {
      const found = await findAccount(input, actor);
      if (!found.ok) return nope(found.say);
      const day = clean(input.date);
      if (day && !isDay(day)) return nope(pick(actor, "Which day was the visit?", "¿Qué día fue la visita?"));
      const rows = (await getSql().query(
        `SELECT visit_id, visit_date::text AS day FROM visits WHERE account_ref = $1 AND btrim(visit_id) <> '' AND ${COUNTED_VISIT()} AND ($2::text = '' OR visit_date = NULLIF($2::text, '')::date) ORDER BY visit_date DESC NULLS LAST, sheet_row DESC LIMIT 5`,
        [found.account.id, day]
      )) as { visit_id: string; day: string }[];
      if (rows.length === 0) return nope(pick(actor, `I can't find a visit at ${found.account.name}${day ? ` on ${dayWords(day, "en")}` : ""}.`, `No encuentro una visita en ${found.account.name}${day ? ` el ${dayWords(day, "es")}` : ""}.`));
      if (day && rows.length > 1) return nope(pick(actor, `There are ${rows.length} visits that day. Open it on the Visits page.`, `Hay ${rows.length} visitas ese día. Ábrela en la página de visitas.`));
      visitId = rows[0].visit_id.trim();
    }
    const visit = await getManagerVisitById(visitId);
    if (!visit) return nope(pick(actor, "I can't find that visit.", "No encuentro esa visita."));
    const fields: ManagerVisitUpdateInput = {};
    const told: string[] = [];
    const note = clean(input.text);
    if (note) {
      const replace = /^(replace|reemplazar|change)/i.test(clean(input.mode));
      fields.notes = replace || !visit.notes.trim() ? note : `${visit.notes.trim()}\n${note}`;
      told.push(replace ? pick(actor, `notes to ${quote(note)}`, `notas a ${quote(note)}`) : pick(actor, `add to the notes ${quote(note)}`, `agregar a las notas ${quote(note)}`));
    }
    if (clean(input.visitType)) {
      const saved = await getFeatureSetting("visitTypes").catch(() => null);
      const types = saved?.active?.length ? saved.active : [...DEFAULT_VISIT_TYPES];
      const asked = clean(input.visitType, 80).toLowerCase();
      const type = types.find((t) => t.toLowerCase() === asked) ?? types.find((t) => t.toLowerCase().includes(asked));
      if (!type) return nope(pick(actor, `Which visit type: ${orList(types, "en")}?`, `¿Qué tipo de visita: ${orList(types, "es")}?`));
      fields.visitType = type;
      told.push(pick(actor, `type to ${type}`, `tipo a ${type}`));
    }
    const due = clean(input.dueDate);
    if (due) {
      if (!isDay(due)) return nope(pick(actor, "Which follow-up day?", "¿Qué día de seguimiento?"));
      fields.followUpNeeded = "Yes";
      fields.followUpDate = due;
      told.push(pick(actor, `follow-up ${dayWords(due, "en")}`, `seguimiento ${dayWords(due, "es")}`));
    }
    if (told.length === 0) return nope(pick(actor, "What should change on that visit?", "¿Qué cambio en esa visita?"));
    const before: ManagerVisitUpdateInput = {};
    for (const key of Object.keys(fields) as (keyof ManagerVisitUpdateInput)[]) before[key] = visit[key];
    return {
      ok: true,
      accountId: visit.accountId,
      data: { visitId: visit.id, accountName: visit.accountName, day: visit.date, fields, before },
      say: pick(actor, `On the visit at ${visit.accountName} from ${visit.date ? dayWords(visit.date, "en") : "an unknown day"}: ${told.join(", ")}.`, `En la visita de ${visit.accountName} del ${visit.date ? dayWords(visit.date, "es") : "día desconocido"}: ${told.join(", ")}.`),
    };
  },
  async commit(data, actor) {
    const visitId = clean(data.visitId);
    const fields = data.fields as ManagerVisitUpdateInput;
    const before = data.before as ManagerVisitUpdateInput;
    await updateManagerVisit(visitId, fields);
    const summary = (Object.keys(fields) as (keyof ManagerVisitUpdateInput)[]).map((key) => `${key}: "${clean(before[key], 80)}" → "${clean(fields[key], 80)}"`).join("; ");
    await appendVisitEditLog({ visitId, editedBy: viaClaude(actor), changeSummary: summary }).catch((error) => console.error("[assistant edit_visit] log:", error instanceof Error ? error.message : error));
    return { resultType: "visit", resultId: visitId, say: pick(actor, `Visit updated. ${UNDO_HINT.en}`, `Visita actualizada. ${UNDO_HINT.es}`) };
  },
  async undo(record, actor) {
    const fields = record.draft.fields as ManagerVisitUpdateInput;
    const before = record.draft.before as ManagerVisitUpdateInput;
    const now = await getManagerVisitById(clean(record.draft.visitId));
    const keys = Object.keys(fields) as (keyof ManagerVisitUpdateInput)[];
    if (!now || keys.some((key) => clean(now[key]) !== clean(fields[key]))) return { ok: false, say: pick(actor, "That visit was changed since. Fix it on the page.", "Esa visita cambió desde entonces. Arréglala en la página.") };
    await updateManagerVisit(now.id, before);
    await appendVisitEditLog({ visitId: now.id, editedBy: viaClaude(actor), changeSummary: "Undone: put back as it was." }).catch(() => {});
    return { ok: true, say: pick(actor, "Put the visit back as it was.", "Dejé la visita como estaba.") };
  },
};

/* ---------- mark_supply_order ---------- */

type OrderRow = { sheet_row: number; order_id: string; order_group_id: string; account_name: string; supply_item: string; status: string; ordered_on: string | null };

const markSupplyOrder: WriteAction = {
  name: "mark_supply_order",
  kind: "write",
  claudeOnly: true,
  about: `{account?, order (words from the item, or the order id), status (${ORDER_STATUSES.join(" / ")}; "delivered" = Completed)}: set a sub supply order's status, like the Supply Orders page. Every item of that one order.`,
  input: WriteInput,
  async prepare(input, actor) {
    if (!suppliesOnPostgres()) return nope(pick(actor, "Supply orders can't be changed by voice here.", "Los pedidos no se pueden cambiar por voz aquí."));
    const status = canonicalOrderStatus(clean(input.status, 40));
    if (!(ORDER_STATUSES as readonly string[]).includes(status)) return nope(pick(actor, `Which status: ${orList([...ORDER_STATUSES], "en")}?`, `¿Qué estado: ${orList([...ORDER_STATUSES], "es")}?`));
    const asked = clean(input.order, 200) || clean(input.text, 200);
    const open = `canonical NOT IN ('Completed', 'Denied', 'Cancelled')`;
    const base = `SELECT * FROM (SELECT sheet_row, btrim(order_id) AS order_id, btrim(order_group_id) AS order_group_id, account_name, COALESCE(account_ref, '') AS account_ref, supply_item, status, ordered_on::text AS ordered_on,
                    CASE WHEN lower(btrim(status)) IN ('completed','complete','delivered','done','closed') THEN 'Completed' WHEN lower(btrim(status)) = 'denied' THEN 'Denied' WHEN lower(btrim(status)) IN ('cancelled','canceled') THEN 'Cancelled' ELSE 'Open' END AS canonical
                  FROM sub_supply_orders) o`;
    let rows: OrderRow[];
    const byId = (await getSql().query(`${base} WHERE (o.order_id = $1 OR o.order_group_id = $1) AND $1 <> ''`, [asked])) as OrderRow[];
    if (byId.length) rows = byId;
    else {
      if (!clean(input.account) && !clean(input.accountId)) return nope(pick(actor, "Which account's order?", "¿El pedido de qué cuenta?"));
      const found = await findAccount(input, actor);
      if (!found.ok) return nope(found.say);
      const list = (await getSql().query(`${base} WHERE ${open} AND (o.account_ref = $2 OR lower(btrim(o.account_name)) = lower($1)) ORDER BY o.sheet_row DESC LIMIT 40`, [found.account.name, found.account.id])) as OrderRow[];
      const wanted = words(asked);
      const hits = wanted.length ? list.filter((row) => hasAll(wanted, row.supply_item)) : list;
      if (hits.length === 0) return nope(pick(actor, `I can't find an open supply order like that for ${found.account.name}.`, `No encuentro un pedido abierto así para ${found.account.name}.`));
      // One order: the items that share its order group (or its order id).
      const key = (row: OrderRow) => row.order_group_id || row.order_id || String(row.sheet_row);
      const groups = [...new Set(hits.map(key))];
      if (groups.length > 1) {
        const shown = groups.slice(0, 3).map((g) => hits.filter((row) => key(row) === g).map((row) => row.supply_item).slice(0, 2).join(" and "));
        return nope(pick(actor, `${groups.length} orders match: ${orList(shown, "en")}. Which one?`, `${groups.length} pedidos coinciden: ${orList(shown, "es")}. ¿Cuál?`));
      }
      rows = list.filter((row) => key(row) === groups[0]);
    }
    const items = rows.map((row) => clean(row.supply_item, 40));
    const shown = items.length > 3 ? `${items.slice(0, 3).join(", ")} and ${items.length - 3} more` : orList(items, actor.language).replace(/ (or|o) /, actor.language === "es" ? " y " : " and ");
    return {
      ok: true,
      data: { status, rows: rows.map((row) => ({ rowNumber: row.sheet_row, orderId: row.order_id, before: row.status })), accountName: clean(rows[0].account_name) },
      say: pick(actor, `Mark the supply order for ${clean(rows[0].account_name)} (${shown}) as ${status}.`, `Marcar el pedido de ${clean(rows[0].account_name)} (${shown}) como ${status}.`),
    };
  },
  async commit(data, actor) {
    const rows = data.rows as { rowNumber: number; orderId: string; before: string }[];
    for (const row of rows) await updateSupplyOrderStatus({ rowNumber: row.rowNumber, orderId: row.orderId, status: clean(data.status) });
    return { resultType: "supply-order", resultId: rows[0]?.orderId || String(rows[0]?.rowNumber ?? ""), say: pick(actor, `Supply order marked ${clean(data.status)}. ${UNDO_HINT.en}`, `Pedido marcado ${clean(data.status)}. ${UNDO_HINT.es}`) };
  },
  async undo(record, actor) {
    const rows = record.draft.rows as { rowNumber: number; orderId: string; before: string }[];
    const status = clean(record.draft.status);
    const now = (await getSql().query(`SELECT sheet_row, status FROM sub_supply_orders WHERE sheet_row = ANY($1::int[])`, [rows.map((row) => row.rowNumber)])) as { sheet_row: number; status: string }[];
    if (now.some((row) => row.status.trim() !== status)) return { ok: false, say: pick(actor, "That order was changed since. Fix it on the page.", "Ese pedido cambió desde entonces. Arréglalo en la página.") };
    for (const row of rows) await updateSupplyOrderStatus({ rowNumber: row.rowNumber, orderId: row.orderId, status: row.before || "New" });
    return { ok: true, say: pick(actor, "Put the order back as it was.", "Dejé el pedido como estaba.") };
  },
};

/* ---------- text_person ---------- */

const textPerson: WriteAction = {
  name: "text_person",
  kind: "send",
  claudeOnly: true,
  about: "{to (a manager's or a sub's name), text (the message)}: send one text message to a manager or a sub. Never a customer. Cannot be undone.",
  input: WriteInput,
  async prepare(input, actor) {
    const asked = clean(input.to, 120);
    const message = clean(input.text, 500);
    if (!asked) return nope(pick(actor, "Who should I text?", "¿A quién le mando el texto?"));
    if (!message) return nope(pick(actor, `What should the text to ${asked} say?`, `¿Qué debe decir el texto para ${asked}?`));
    const word = asked.toLowerCase().replace(/^(the )?sub /, "").trim();
    type Person = { kind: "manager" | "sub"; id: string; name: string; phone: string };
    const people: Person[] = [];
    for (const manager of await listBoardManagers()) {
      const name = manager.name.toLowerCase();
      if (name === word || name.split(/\s+/)[0] === word.split(/\s+/)[0]) {
        const contact = await staffContact(manager.id, { managersOnly: true }).catch(() => null);
        people.push({ kind: "manager", id: manager.id, name: manager.name, phone: contact?.phone ?? "" });
      }
    }
    const like = `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const subs = (await getSql()`
      SELECT id, COALESCE(NULLIF(btrim(company_name), ''), NULLIF(btrim(contact_name), ''), id) AS name, COALESCE(phone, '') AS phone
      FROM subcontractors
      WHERE lower(COALESCE(status, '')) NOT LIKE 'inactive%' AND (company_name ILIKE ${like} OR contact_name ILIKE ${like})
      ORDER BY company_name LIMIT 6
    `) as { id: string; name: string; phone: string }[];
    for (const sub of subs) people.push({ kind: "sub", id: sub.id, name: clean(sub.name), phone: clean(sub.phone) });
    if (people.length === 0) return nope(pick(actor, `I can't find a manager or sub called ${asked}.`, `No encuentro un gerente o sub llamado ${asked}.`));
    if (people.length > 1) return nope(pick(actor, `Which ${asked}: ${orList(people.map((p) => `${p.name} (${p.kind})`), "en")}?`, `¿Cuál ${asked}: ${orList(people.map((p) => `${p.name} (${p.kind === "sub" ? "sub" : "gerente"})`), "es")}?`));
    const person = people[0];
    if (!person.phone) return nope(pick(actor, `${person.name} has no phone number on file.`, `${person.name} no tiene teléfono guardado.`));
    const sent = `${message} - ${actor.name}, Cleaning World`;
    return {
      ok: true,
      subId: person.kind === "sub" ? person.id : "",
      data: { phone: person.phone, name: person.name, kind: person.kind, text: sent },
      say: pick(actor, `Text ${person.name}: ${quote(sent)}. ${CANT_UNDO.en}`, `Mandar un texto a ${person.name}: ${quote(sent)}. ${CANT_UNDO.es}`),
    };
  },
  async commit(data, actor) {
    const result = await sendSms(clean(data.phone), String(data.text ?? ""), "assistant/text_person");
    if (!result.success) throw new SayError(pick(actor, `The text to ${clean(data.name)} didn't go out${result.error ? `: ${result.error}` : ""}.`, `El texto a ${clean(data.name)} no salió${result.error ? `: ${result.error}` : ""}.`));
    return { resultType: data.kind === "sub" ? "sub-text" : "manager-text", resultId: String(result.textId ?? ""), say: pick(actor, `Texted ${clean(data.name)}.`, `Le mandé el texto a ${clean(data.name)}.`) };
  },
};

export const CLAUDE_WRITE_ACTIONS: WriteAction[] = [updateComplaint, closeComplaintAction, cancelCwNowTask, editVisit, markSupplyOrder, textPerson];

