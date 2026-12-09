// Voice actions step 3 (Dec 2026): office write actions for Muse, in the chat
// (Ask Muse), Drive mode and the outside Muse voice agent. Server only.
// Registered in lib/assistant/registry.ts; run only through
// lib/assistant/core.ts (read-back -> "yes" -> done, undo, Activity Log,
// per-person on/off, hourly limits).
//
//   add_complaint   a new complaint, saved like the New complaint form
//                   (appendComplaint) with the office's usual new-complaint
//                   email. The sub is texted + emailed ONLY when the read-back
//                   said so and the person said yes (the owner's rule: Muse
//                   asks before texting). "No text" in the request = the sub
//                   is not told (Notify sub on the complaint does it later).
//                   No undo by voice: close it on the complaint page.
//   add_extra_job   a new extra job, saved like the Extra Jobs form
//                   (checkNewExtraJob + createExtraJob, which makes the Sale
//                   and the commission), then the office's set-up email. The
//                   read-back says the account, the description, the price
//                   (or "no charge"), sub (with sub pay) or in-house, who sold
//                   it and how it came in. Undo: the job is CANCELLED (its
//                   Sale with it), never deleted, while it is still on Set up.
//   edit_account    ONE of these account fields, nothing else: contact name,
//                   phone, email, alarm code, access notes (Key / Alarm /
//                   Access Info; a gate code is added there). Saved like the
//                   Edit Account page (updateAccountFieldsDirect). Never the
//                   price, sub pay, status or sub. Undo: the old value is put
//                   back, if nobody changed it since.
//
// Same permissions as the staff pages (managers and the owner can do each of
// these there). No deletes.

import { getSql } from "@/lib/db";
import { appendComplaint } from "@/lib/data/complaints";
import { sendInternalNotification } from "@/lib/email";
import { notifySubOfComplaint } from "@/lib/complaintSubNotice";
import { accountForAction } from "@/lib/pg/ask-muse";
import { checkNewExtraJob, SOURCES, type ExtraJobSource, type NewExtraJob } from "@/lib/extraJobs";
import { cancelExtraJob, createExtraJob, extraJobsReady, getFormChoices, inHouseReady, noChargeReady, stampEmailed, subPayBlankReady } from "@/lib/pg/extra-jobs";
import { sendExtraJobCancelled, sendExtraJobSetUp } from "@/lib/extraJobEmail";
import { updateAccountFieldsDirect } from "@/lib/data/accounts";
import { accountEmailProblem } from "@/lib/emailAddress";
import { invalidateCached } from "@/lib/serverCache";
import { SayError } from "@/lib/assistant/say-error";
import type { WriteAction } from "@/lib/assistant/registry";
import { by, clean, dayWords, findAccount, isDay, later, nope, orList, originOf, pick, quote, todayNY, undoneBy, UNDO_HINT, WriteInput } from "@/lib/assistant/writes";

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
const CANT_UNDO = { en: "This one can't be undone by voice.", es: "Esta no se puede deshacer por voz." } as const;

/* ---------- add_complaint ---------- */

const PRIORITIES = ["Low", "Medium", "High", "Urgent"];
const PRIORITY_ES: Record<string, string> = { Low: "baja", Medium: "media", High: "alta", Urgent: "urgente" };

function priorityOf(asked: string): string {
  const word = clean(asked, 20).toLowerCase();
  if (!word) return "Medium";
  const spanish: Record<string, string> = { baja: "Low", media: "Medium", alta: "High", urgente: "Urgent" };
  return PRIORITIES.find((p) => p.toLowerCase() === word) ?? spanish[word] ?? "";
}

const addComplaint: WriteAction = {
  name: "add_complaint",
  // It can text the sub: counted with the sends.
  kind: "send",
  about:
    '{account, the problem as text, priority? (Low / Medium / High / Urgent; default Medium), notify? (false when they say "don\'t text the sub" / "no text")}: add a complaint. The read-back says whether the sub gets a text and an email.',
  input: WriteInput,
  async prepare(input, actor) {
    const found = await findAccount(input, actor);
    if (!found.ok) return nope(found.say);
    const account = found.account;
    const issue = clean(input.text);
    if (!issue) return nope(pick(actor, `What's the complaint at ${account.name}?`, `¿Cuál es la queja en ${account.name}?`));
    const priority = priorityOf(clean(input.priority));
    if (!priority) return nope(pick(actor, "What priority: low, medium, high or urgent?", "¿Qué prioridad: baja, media, alta o urgente?"));
    const manager = (await accountForAction(account.id).catch(() => null))?.manager ?? "";

    // Who would be told: the account's sub (lib/complaintSubNotice.ts sends an email and a text).
    let subName = "";
    let subPhone = false;
    let subEmail = false;
    if (account.subId) {
      const subs = (await getSql()`SELECT company_name, contact_name, phone, email FROM subcontractors WHERE id = ${account.subId} LIMIT 1`) as { company_name: string; contact_name: string; phone: string; email: string }[];
      if (subs[0]) {
        subName = clean(subs[0].company_name) || clean(subs[0].contact_name) || "the sub";
        subPhone = clean(subs[0].phone) !== "";
        subEmail = clean(subs[0].email) !== "";
      }
    }
    const wantsNotice = input.notify !== false;
    const notify = wantsNotice && Boolean(subName) && (subPhone || subEmail);
    const ways = (language: "en" | "es") =>
      subPhone && subEmail ? (language === "es" ? "un texto y un correo" : "a text and an email") : subPhone ? (language === "es" ? "un texto" : "a text") : language === "es" ? "un correo" : "an email";
    const told = !subName
      ? pick(actor, "No sub is set on this account, so no sub is texted.", "Esta cuenta no tiene sub, así que no se le manda texto a ningún sub.")
      : !wantsNotice
        ? pick(actor, `${subName} is NOT texted. Use Notify sub on the complaint later.`, `NO se le manda texto a ${subName}. Usa Notify sub en la queja después.`)
        : !notify
          ? pick(actor, `${subName} has no phone or email on file, so nobody is texted.`, `${subName} no tiene teléfono ni correo, así que no se le avisa.`)
          : pick(actor, `This sends ${subName} ${ways("en")} about it. To save it without telling the sub, say no text.`, `Esto le manda a ${subName} ${ways("es")}. Para guardarla sin avisar al sub, di sin texto.`);
    const pri = pick(actor, `${priority} priority`, `prioridad ${PRIORITY_ES[priority]}`);
    return {
      ok: true,
      accountId: account.id,
      subId: account.subId,
      data: { accountId: account.id, accountName: account.name, issue, priority, manager, subName, notify },
      say: pick(
        actor,
        `Add a ${pri} complaint for ${account.name}: ${quote(issue)}. ${told} The office gets the usual email. ${CANT_UNDO.en}`,
        `Agregar una queja de ${pri} para ${account.name}: ${quote(issue)}. ${told} La oficina recibe el correo de siempre. ${CANT_UNDO.es}`
      ),
    };
  },
  async commit(data, actor) {
    const fields = {
      accountId: clean(data.accountId),
      accountName: clean(data.accountName),
      complaintDate: todayNY(),
      issue: clean(data.issue),
      priority: clean(data.priority) || "Medium",
      complaintValidity: "Needs Review",
      status: "Open",
      reportedBy: "",
      // The New complaint form starts it on the account's manager.
      assignedTo: clean(data.manager),
      lastFollowUpDate: "",
      notes: `Added by ${actor.via || "Muse"} for ${actor.name}.`,
    };
    const id = await appendComplaint(fields);
    // The office's usual new-complaint email (app/api/complaints addComplaint), after the answer.
    await later(async () => {
      await sendInternalNotification(`New Complaint Created - ${fields.accountName || "Cleaning World"}`, [
        `Account: ${fields.accountName || "-"}`,
        `Complaint Date: ${fields.complaintDate}`,
        `Issue: ${fields.issue || "-"}`,
        `Priority: ${fields.priority}`,
        `Status: ${fields.status}`,
        `Validity: ${fields.complaintValidity}`,
        `Assigned To: ${fields.assignedTo || "-"}`,
        `Subcontractor: ${clean(data.subName) || "-"}`,
        `Reported By: ${by(actor)} (by voice / Muse)`,
        `Notes: ${fields.notes}`,
      ]).catch((error) => console.error("[assistant add_complaint] office email:", error instanceof Error ? error.message : error));
    });
    // Only when the read-back said the sub is told and the person said yes.
    if (data.notify === true) {
      const origin = originOf(actor);
      await later(async () => {
        await notifySubOfComplaint({ key: id, origin, by: by(actor) }).catch((error) => console.error("[assistant add_complaint] sub notice:", error instanceof Error ? error.message : error));
      });
    }
    const sent = data.notify === true ? pick(actor, ` ${clean(data.subName)} is being told.`, ` Se le está avisando a ${clean(data.subName)}.`) : "";
    return { resultType: "complaint", resultId: id, say: pick(actor, `Complaint added for ${clean(data.accountName)}.${sent}`, `Queja agregada para ${clean(data.accountName)}.${sent}`) };
  },
};

/* ---------- add_extra_job ---------- */

/** A sub by name (company or contact), from the Extra Jobs form's own list. */
function matchSub(asked: string, subs: { id: string; name: string }[]): { id: string; name: string }[] {
  const word = clean(asked, 120).toLowerCase();
  if (!word) return [];
  const exact = subs.filter((s) => s.name.toLowerCase() === word);
  if (exact.length) return exact;
  return subs.filter((s) => s.name.toLowerCase().includes(word) || word.split(/\s+/).every((part) => part.length > 1 && s.name.toLowerCase().includes(part)));
}

/** The sub's company name, for saying it (the form's list leads with the contact's name). */
async function subCompanyName(id: string): Promise<string> {
  const rows = (await getSql()`SELECT COALESCE(NULLIF(btrim(company_name), ''), NULLIF(btrim(contact_name), ''), id) AS name FROM subcontractors WHERE id = ${id} LIMIT 1`) as { name: string }[];
  return clean(rows[0]?.name);
}

const SOURCE_WORDS: Record<string, ExtraJobSource> = { call: "call", phone: "call", llamada: "call", text: "text", texto: "text", email: "email", correo: "email", portal: "portal" };

const addExtraJob: WriteAction = {
  name: "add_extra_job",
  // Money: a Sale and a commission are made. Counted with the writes; the read-back says every number.
  kind: "write",
  about:
    "{account, what the job is as text, price (the customer price) OR noCharge true, sub? (name; default the account's sub) with subPay, OR inHouse true with crew?, date? (default today), soldBy? (default you), source? (call / text / email / portal)}: create an extra job. It makes the Sale and commission and emails the office.",
  input: WriteInput,
  async prepare(input, actor) {
    if (!(await extraJobsReady())) return nope(pick(actor, "Extra Jobs isn't set up here yet.", "Extra Jobs todavía no está listo aquí."));
    const found = await findAccount(input, actor);
    if (!found.ok) return nope(found.say);
    const account = found.account;
    const description = clean(input.text);
    if (!description) return nope(pick(actor, `What's the extra job at ${account.name}?`, `¿Cuál es el trabajo extra en ${account.name}?`));
    const day = clean(input.date) || todayNY();
    if (!isDay(day)) return nope(pick(actor, "Which day is the job?", "¿Qué día es el trabajo?"));

    // Price or no charge: one of the two, said out loud.
    const noCharge = input.noCharge === true;
    if (noCharge && !(await noChargeReady())) return nope(pick(actor, "No charge isn't set up here yet. What's the customer price?", "Sin cargo todavía no está listo aquí. ¿Cuál es el precio para el cliente?"));
    const price = typeof input.price === "number" ? Math.round(input.price * 100) / 100 : NaN;
    if (!noCharge && !(price > 0)) return nope(pick(actor, `What's the customer price for the job at ${account.name}? Or say no charge.`, `¿Cuál es el precio para el cliente del trabajo en ${account.name}? O di sin cargo.`));

    // Sub or in-house.
    const inHouse = input.inHouse === true;
    if (inHouse && !(await inHouseReady())) return nope(pick(actor, "In-house isn't set up here yet. Which sub does it?", "In-house todavía no está listo aquí. ¿Qué sub lo hace?"));
    const choices = await getFormChoices(by(actor));
    let sub: { id: string; name: string } | null = null;
    if (!inHouse) {
      const asked = clean(input.sub);
      if (asked) {
        const hits = matchSub(asked, choices.subs);
        if (hits.length === 0) return nope(pick(actor, `I can't find a sub called ${asked}. Which sub does it, or is it in-house?`, `No encuentro un sub llamado ${asked}. ¿Qué sub lo hace, o es in-house?`));
        if (hits.length > 1) return nope(pick(actor, `Which sub: ${orList(hits.slice(0, 4).map((s) => s.name), "en")}?`, `¿Qué sub: ${orList(hits.slice(0, 4).map((s) => s.name), "es")}?`));
        sub = hits[0];
      } else if (account.subId) {
        sub = choices.subs.find((s) => s.id === account.subId) ?? null;
      }
      if (!sub) return nope(pick(actor, `Who does the job at ${account.name}: which sub, or in-house?`, `¿Quién hace el trabajo en ${account.name}: qué sub, o in-house?`));
    }
    const subPay = inHouse ? 0 : typeof input.subPay === "number" ? Math.round(input.subPay * 100) / 100 : null;
    if (!inHouse && subPay === null && !(noCharge && (await subPayBlankReady()))) return nope(pick(actor, `How much is the sub pay for ${sub?.name}?`, `¿Cuánto es el pago del sub para ${sub?.name}?`));
    if (subPay !== null && subPay < 0) return nope(pick(actor, "How much is the sub pay?", "¿Cuánto es el pago del sub?"));

    // Who sold it: said, else the person asking when they're on the list.
    let soldBy = "";
    if (!noCharge) {
      const asked = clean(input.soldBy, 80).toLowerCase();
      const me = choices.sellers.find((name) => name.toLowerCase() === actor.name.toLowerCase());
      const named = asked && !/^(me|i|yo|mi)$/.test(asked) ? choices.sellers.filter((name) => name.toLowerCase() === asked || name.toLowerCase().split(/\s+/)[0] === asked.split(/\s+/)[0]) : [];
      if (asked && !/^(me|i|yo|mi)$/.test(asked) && named.length !== 1) return nope(pick(actor, `Who sold it: ${orList(choices.sellers.slice(0, 6), "en")}?`, `¿Quién lo vendió: ${orList(choices.sellers.slice(0, 6), "es")}?`));
      soldBy = named[0] ?? me ?? "";
      if (!soldBy) return nope(pick(actor, "Who sold it?", "¿Quién lo vendió?"));
    }
    const source = SOURCE_WORDS[clean(input.source, 20).toLowerCase()] ?? "call";
    const crewNames = inHouse ? clean(input.crew, 200) : "";

    const job: NewExtraJob = {
      accountId: account.id,
      accountName: account.name,
      source,
      description,
      jobDate: day,
      customerPrice: noCharge ? 0 : price,
      subId: sub?.id ?? "",
      subName: sub?.name ?? "",
      subPay,
      inHouse,
      crewNames,
      noCharge,
      soldBy,
      woNumber: "",
      commissionType: "one_time",
    };
    const problem = checkNewExtraJob(job);
    if (problem) return nope(pick(actor, `I can't make that job yet: ${problem}`, `Todavía no puedo crear ese trabajo: ${problem}`));

    const subWords = sub ? (await subCompanyName(sub.id)) || sub.name : "";
    const sourceLabel = SOURCES.find((s) => s.value === source)?.label.toLowerCase() ?? source;
    const en = [
      `Create an extra job at ${account.name} for ${dayWords(day, "en")}: ${quote(description)}.`,
      noCharge ? "No charge to the customer, so no Sale and no commission." : `Customer price ${money(price)}. Sold by ${soldBy}, 10% commission, and a ${money(price)} Sale is made.`,
      inHouse ? `Done in-house by our own crew${crewNames ? ` (${crewNames})` : ""}.` : `Done by ${subWords}, sub pay ${subPay === null ? "left blank" : money(subPay)}.`,
      `It came in by ${sourceLabel}. The office gets the set-up email.`,
    ].join(" ");
    const es = [
      `Crear un trabajo extra en ${account.name} para ${dayWords(day, "es")}: ${quote(description)}.`,
      noCharge ? "Sin cargo al cliente, así que no hay venta ni comisión." : `Precio al cliente ${money(price)}. Lo vendió ${soldBy}, comisión del 10%, y se crea una venta de ${money(price)}.`,
      inHouse ? `Lo hace nuestro equipo (in-house)${crewNames ? ` (${crewNames})` : ""}.` : `Lo hace ${subWords}, pago del sub ${subPay === null ? "en blanco" : money(subPay)}.`,
      `Entró por ${sourceLabel}. La oficina recibe el correo.`,
    ].join(" ");
    return { ok: true, accountId: account.id, subId: sub?.id ?? "", data: { job, accountName: account.name }, say: pick(actor, en, es) };
  },
  async commit(data, actor) {
    const given = data.job as NewExtraJob;
    // Checked again at the moment of saving (the read-back may be minutes old).
    const problem = checkNewExtraJob(given);
    if (problem) throw new SayError(pick(actor, `Nothing was saved: ${problem}`, `No se guardó nada: ${problem}`));
    const job = await createExtraJob(given, by(actor));
    const origin = originOf(actor);
    await later(async () => {
      try {
        if (await sendExtraJobSetUp(job, origin)) await stampEmailed(job.id, "setup");
      } catch (error) {
        console.error("[assistant add_extra_job] set-up email:", error instanceof Error ? error.message : error);
      }
    });
    return {
      resultType: "extra-job",
      resultId: job.id,
      say: pick(actor, `Extra job ${job.jobNumber} created at ${clean(data.accountName)}. ${UNDO_HINT.en}`, `Trabajo extra ${job.jobNumber} creado en ${clean(data.accountName)}. ${UNDO_HINT.es}`),
    };
  },
  async undo(record, actor) {
    const result = await cancelExtraJob(record.resultId, by(actor), undoneBy(actor));
    if (result === "not-found") return { ok: false, say: pick(actor, "That extra job is gone.", "Ese trabajo extra ya no está.") };
    if (result === "locked") return { ok: false, say: pick(actor, "That job is done or already cancelled. Change it on its page.", "Ese trabajo ya está hecho o cancelado. Cámbialo en su página.") };
    const origin = originOf(actor);
    await later(async () => {
      try {
        if (await sendExtraJobCancelled(result, origin)) await stampEmailed(result.id, "cancel");
      } catch (error) {
        console.error("[assistant add_extra_job] cancel email:", error instanceof Error ? error.message : error);
      }
    });
    return { ok: true, say: pick(actor, `Cancelled extra job ${result.jobNumber}, and its Sale. The office is told.`, `Cancelé el trabajo extra ${result.jobNumber} y su venta. La oficina recibe el aviso.`) };
  },
};

/* ---------- edit_account ---------- */

// The ONLY fields Muse may change (owner's list, Dec 9 2026). Header = the account's column as the Edit page and History name it.
type FieldKey = "contactName" | "phone" | "email" | "alarmCode" | "keyAlarmAccessInfo";
const FIELDS: { key: FieldKey; header: string; en: string; es: string; words: RegExp }[] = [
  { key: "contactName", header: "Contact Name", en: "contact name", es: "nombre de contacto", words: /^(contact|contact name|contact person|nombre|nombre de contacto|contacto)$/ },
  { key: "phone", header: "Phone", en: "phone", es: "teléfono", words: /^(phone|phone number|number|telefono|teléfono|numero|número)$/ },
  { key: "email", header: "Email", en: "email", es: "correo", words: /^(email|e-mail|email address|correo|correo electronico|correo electrónico)$/ },
  { key: "alarmCode", header: "Alarm Code", en: "alarm code", es: "código de alarma", words: /^(alarm|alarm code|codigo de alarma|código de alarma|alarma)$/ },
  { key: "keyAlarmAccessInfo", header: "Key / Alarm / Access Info", en: "access notes", es: "notas de acceso", words: /^(access|access notes|access info|key|keys|key info|gate|gate code|acceso|notas de acceso|porton|portón|codigo del porton|código del portón)$/ },
];
const ACCOUNT_LISTS = ["getAccounts", "accounts", "getAllAccounts", "allAccounts", "getMapAccounts", "mapAccounts"];

const editAccount: WriteAction = {
  name: "edit_account",
  kind: "write",
  about:
    '{account, field (contact name / phone / email / alarm code / access notes / gate code), value, mode? ("add" or "replace"; access notes and gate codes default to add)}: change ONE of these on the account. Nothing else on an account can be changed by voice.',
  input: WriteInput,
  async prepare(input, actor) {
    const found = await findAccount(input, actor);
    if (!found.ok) return nope(found.say);
    const account = found.account;
    const asked = clean(input.field, 40).toLowerCase();
    const field = FIELDS.find((f) => f.words.test(asked));
    if (!field) {
      return nope(
        pick(
          actor,
          "I can only change the contact name, phone, email, alarm code or access notes. Prices, sub pay, status and the sub are changed on the account page.",
          "Solo puedo cambiar el nombre de contacto, teléfono, correo, código de alarma o notas de acceso. Precios, pago del sub, estado y el sub se cambian en la página de la cuenta."
        )
      );
    }
    const gate = /gate|port[oó]n/.test(asked);
    let value = clean(input.value, 1000);
    if (!value) return nope(pick(actor, `What's the new ${field.en} for ${account.name}?`, `¿Cuál es el nuevo ${field.es} para ${account.name}?`));
    if (gate && !/gate|port[oó]n/i.test(value)) value = `Gate code: ${value}`;
    if (field.key === "email") {
      value = value.replace(/\s+/g, "").toLowerCase();
      const problem = accountEmailProblem(value);
      if (problem) return nope(pick(actor, `That email doesn't look right: ${value}. Say it again.`, `Ese correo no se ve bien: ${value}. Dímelo otra vez.`));
    }
    if (field.key === "phone" && (value.replace(/\D/g, "").length < 10 || value.replace(/\D/g, "").length > 15)) return nope(pick(actor, "That phone number looks short. Say all ten digits.", "Ese número se ve corto. Dime los diez dígitos."));

    const rows = (await getSql().query(`SELECT COALESCE(contact_name, '') AS "contactName", COALESCE(phone, '') AS phone, COALESCE(email, '') AS email, COALESCE(alarm_code, '') AS "alarmCode", COALESCE(key_alarm_access_info, '') AS "keyAlarmAccessInfo" FROM accounts WHERE btrim(id) = $1 LIMIT 1`, [account.id])) as Record<FieldKey, string>[];
    if (!rows[0]) return nope(pick(actor, `I can't open ${account.name}. Change it on the account page.`, `No puedo abrir ${account.name}. Cámbialo en la página de la cuenta.`));
    // As saved (line breaks kept): clean() would flatten multi-line access notes.
    const before = String(rows[0][field.key] ?? "").trim();
    const mode = clean(input.mode, 20).toLowerCase();
    const adds = field.key === "keyAlarmAccessInfo" ? !/^(replace|set|change|reemplazar|cambiar)$/.test(mode) : /^(add|append|agregar|añadir)$/.test(mode);
    const after = adds && before ? `${before}\n${value}` : value;
    if (after === before) return nope(pick(actor, `${account.name}'s ${field.en} is already that.`, `El ${field.es} de ${account.name} ya es ese.`));
    const say = adds && before
      ? pick(actor, `Add to ${account.name}'s ${field.en}: ${quote(value)}.`, `Agregar a las ${field.es} de ${account.name}: ${quote(value)}.`)
      : before
        ? pick(actor, `Change ${account.name}'s ${field.en} from ${quote(before)} to ${quote(value)}.`, `Cambiar el ${field.es} de ${account.name} de ${quote(before)} a ${quote(value)}.`)
        : pick(actor, `Set ${account.name}'s ${field.en} to ${quote(value)}.`, `Poner el ${field.es} de ${account.name}: ${quote(value)}.`);
    return { ok: true, accountId: account.id, subId: account.subId, data: { accountId: account.id, accountName: account.name, field: field.key, before, after }, say };
  },
  async commit(data, actor) {
    const field = FIELDS.find((f) => f.key === data.field);
    if (!field) throw new Error(`edit_account: field "${String(data.field)}" is not allowed`);
    const accountId = clean(data.accountId);
    // Only if nobody changed it since the read-back.
    const rows = (await getSql().query(`SELECT COALESCE(${columnOf(field.key)}, '') AS v FROM accounts WHERE btrim(id) = $1 LIMIT 1`, [accountId])) as { v: string }[];
    if (!rows[0]) throw new SayError(pick(actor, "That account isn't there any more. Nothing was saved.", "Esa cuenta ya no está. No se guardó nada."));
    if (String(rows[0].v ?? "").trim() !== String(data.before ?? "").trim()) throw new SayError(pick(actor, "Someone changed it just now. Nothing was saved. Ask me again.", "Alguien lo cambió hace un momento. No se guardó nada. Pídemelo otra vez."));
    await updateAccountFieldsDirect(accountId, { [field.key]: String(data.after ?? "") });
    await Promise.all(ACCOUNT_LISTS.map((key) => invalidateCached(`accounts:${key}`)));
    return {
      // entity "account": the account's History shows it (the Activity Log row has the read-back, old -> new).
      resultType: "account",
      resultId: accountId,
      say: pick(actor, `Saved ${clean(data.accountName)}'s ${field.en}. ${UNDO_HINT.en}`, `Guardé el ${field.es} de ${clean(data.accountName)}. ${UNDO_HINT.es}`),
    };
  },
  async undo(record, actor) {
    const field = FIELDS.find((f) => f.key === record.draft.field);
    if (!field) return { ok: false, say: pick(actor, "I can't undo that one. Change it on the account page.", "No puedo deshacer esa. Cámbiala en la página de la cuenta.") };
    const accountId = clean(record.draft.accountId);
    const rows = (await getSql().query(`SELECT COALESCE(${columnOf(field.key)}, '') AS v FROM accounts WHERE btrim(id) = $1 LIMIT 1`, [accountId])) as { v: string }[];
    if (!rows[0] || String(rows[0].v ?? "").trim() !== String(record.draft.after ?? "").trim()) return { ok: false, say: pick(actor, "That was changed since. Fix it on the account page.", "Eso cambió desde entonces. Arréglalo en la página de la cuenta.") };
    await updateAccountFieldsDirect(accountId, { [field.key]: String(record.draft.before ?? "") });
    await Promise.all(ACCOUNT_LISTS.map((key) => invalidateCached(`accounts:${key}`)));
    return { ok: true, say: pick(actor, `Put back ${clean(record.draft.accountName)}'s old ${field.en}.`, `Volví a poner el ${field.es} anterior de ${clean(record.draft.accountName)}.`) };
  },
};

function columnOf(key: FieldKey): string {
  return { contactName: "contact_name", phone: "phone", email: "email", alarmCode: "alarm_code", keyAlarmAccessInfo: "key_alarm_access_info" }[key];
}

export const OFFICE_WRITE_ACTIONS: WriteAction[] = [addComplaint, addExtraJob, editAccount];
