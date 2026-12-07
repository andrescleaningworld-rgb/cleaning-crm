"use client";

// One quick form, under a minute: account, Customer pays / No charge to
// customer (migration 098: no price, no Who sold it, no Sale; the sub is
// still paid), how it came in, what the job is,
// date, customer price, sub, sub pay, who sold it, the commission (One-time
// 10% or Recurring 4% with its start and end dates, migration 078), an
// optional Customer WO #, and (migration 061) an optional Estimate # and
// approved estimate file(s). Saving it also creates its Sale at that % and tells the
// office by email. The estimate files upload after the job is saved; one
// that does not upload never undoes the save.
//
// The same form changes a job that is still on "Set up" (`editId`): every
// field can be changed, and the job's Sale is changed to match.

import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { BigButton, CHEER, EmptyState, ErrorBox, Field, Screen, SelectField, SkeletonList, TextAreaField, showToast } from "@/app/ui";
import { DraftNotice, useFormDraft } from "@/app/components/form-draft";
import {
  EXTRA_JOBS_RULE,
  EXTRA_JOB_COMMISSIONS,
  IN_HOUSE_LONG,
  NO_CHARGE_LONG,
  SOURCES,
  checkNewExtraJob,
  searchAccounts,
  todayDay,
  type AccountChoice,
  type ExtraJob,
  type ExtraJobCommission,
  type ExtraJobSource,
  type FormChoices,
} from "@/lib/extraJobs";
import { ESTIMATE_ACCEPT, uploadEstimate } from "../estimates";
import styles from "../extra-jobs.module.css";

type State = "loading" | "off" | "missing" | "locked" | "failed" | "ready" | "no-estimate" | "already-made";

/** What a Markate estimate fills in (GET /api/markate?extraJob=<id>). */
type MarkateFill = { id: string; estimateNumber: string; customerName: string; description: string; price: string; accountId: string; estimateUrl: string; extraJob: { id: string; number: string } | null };

/** The Sub dropdown's value for "In-house (Cleaning World crew)". Never a real sub ID: it is saved as inHouse, not as a sub. */
const IN_HOUSE_CHOICE = "__in_house__";

/**
 * Find the account by typing: 2 letters or more show up to 8 accounts whose
 * name or address has that text anywhere, active ones first. Tap one to pick
 * it.
 */
function AccountSearch({ accounts, disabled, onPick }: { accounts: AccountChoice[]; disabled: boolean; onPick: (account: AccountChoice) => void }) {
  const [text, setText] = useState("");
  const inputId = useId();
  const listId = useId();
  const matches = useMemo(() => searchAccounts(accounts, text), [accounts, text]);
  const typedEnough = text.trim().length >= 2;
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={inputId}>
        Account
      </label>
      <span className="ui-hint">Type 2 letters or more of the name or the address.</span>
      <input
        id={inputId}
        className="ui-input"
        type="search"
        autoComplete="off"
        placeholder="Find the account"
        value={text}
        disabled={disabled}
        aria-controls={listId}
        onChange={(event) => setText(event.target.value)}
      />
      <div id={listId} role="group" aria-label="Matching accounts" aria-live="polite">
        {!typedEnough ? null : matches.length === 0 ? (
          <p className="ui-muted">No account with that name or address.</p>
        ) : (
          <ul className={styles.results}>
            {matches.map((account) => (
              <li key={account.id}>
                <button type="button" className={styles.result} disabled={disabled} onClick={() => onPick(account)}>
                  <span className={styles.resultName}>{account.name}</span>
                  {account.address ? <span className={styles.resultAddress}>{account.address}</span> : null}
                  {account.active ? null : <span className={styles.resultOff}>Not active</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** This form inside another one (the CW Now to-do form): that form picks the account and presses Save. */
export type EmbeddedExtraJob = {
  accountName: string;
  /** Set by this form. Saves the real job; null when it is not saved (the form says why). */
  saveRef: MutableRefObject<(() => Promise<ExtraJob | null>) | null>;
  onChange: (facts: { description: string; jobDate: string; inHouse: boolean }) => void;
};

export default function ExtraJobForm({ accountId: startAccountId = "", editId = "", from = "", returnTo = "", markateId = "", embedded }: { accountId?: string; editId?: string; from?: string; /** Opened from the Markate checked popup: filled from this estimate. */ markateId?: string; /** Opened from an account page: Save goes back there (lib/returnTo.ts). */ returnTo?: string; embedded?: EmbeddedExtraJob }) {
  const router = useRouter();
  const embeddedName = embedded?.accountName ?? "";
  const isEmbedded = Boolean(embedded);
  const [state, setState] = useState<State>("loading");
  const [choices, setChoices] = useState<FormChoices | null>(null);
  const [jobNumber, setJobNumber] = useState("");
  const [accountId, setAccountId] = useState(startAccountId);
  const [source, setSource] = useState<ExtraJobSource>("call");
  const [description, setDescription] = useState("");
  const [jobDate, setJobDate] = useState(() => todayDay());
  const [price, setPrice] = useState("");
  const [subId, setSubId] = useState("");
  const [subPay, setSubPay] = useState("");
  const [crewNames, setCrewNames] = useState("");
  // No charge to customer (migration 098). Starts as "Customer pays".
  const [noChargeChoice, setNoChargeChoice] = useState(false);
  // The job had a Sale when it was opened (change form): switching to No charge cancels it.
  const [hadSale, setHadSale] = useState(false);
  const [soldBy, setSoldBy] = useState("");
  const [commissionType, setCommissionType] = useState<ExtraJobCommission>("one_time");
  const [recurringStartDate, setRecurringStartDate] = useState("");
  const [recurringEndDate, setRecurringEndDate] = useState("");
  const [woNumber, setWoNumber] = useState("");
  const [estimateNumber, setEstimateNumber] = useState("");
  const [estimatesOn, setEstimatesOn] = useState(false);
  // Estimate files already on the job (change form), and the ones picked here, waiting for Save.
  const [estimateCount, setEstimateCount] = useState(0);
  const [estimateFiles, setEstimateFiles] = useState<File[]>([]);
  const estimateInput = useRef<HTMLInputElement>(null);
  const [markate, setMarkate] = useState<MarkateFill | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Unsaved typing is kept on this computer until Save (app/components/form-draft.tsx). Estimate files are not kept.
  const draft = useFormDraft(
    editId ? `edit-extra-job:${editId}` : markateId ? `new-extra-job:markate:${markateId}` : `new-extra-job:${startAccountId}`,
    { accountId, source, description, jobDate, price, subId, subPay, crewNames, noCharge: noChargeChoice, soldBy, commissionType, recurringStartDate, recurringEndDate, woNumber, estimateNumber },
    {
      // Inside the CW Now form nothing is kept: an old draft must never fill in a price by itself.
      ready: state === "ready" && !isEmbedded,
      onRestore: (kept) => {
        setAccountId(kept.accountId);
        setSource(kept.source);
        setDescription(kept.description);
        setJobDate(kept.jobDate);
        setPrice(kept.price);
        setSubId(kept.subId);
        setSubPay(kept.subPay);
        setCrewNames(kept.crewNames);
        // A draft from before this choice existed has none: the customer pays.
        setNoChargeChoice(kept.noCharge === true);
        setSoldBy(kept.soldBy);
        // A draft from before this choice existed has none: One-time.
        setCommissionType(kept.commissionType === "recurring" ? "recurring" : "one_time");
        setRecurringStartDate(kept.recurringStartDate ?? "");
        setRecurringEndDate(kept.recurringEndDate ?? "");
        setWoNumber(kept.woNumber);
        setEstimateNumber(kept.estimateNumber);
      },
    }
  );

  useEffect(() => {
    const load = async () => {
      const response = await fetch("/api/extra-jobs?view=form", { cache: "no-store" });
      const body = (await response.json()) as { success?: boolean; ready?: boolean; estimatesOn?: boolean } & Partial<FormChoices>;
      if (body.success !== true) throw new Error("failed");
      if (body.ready !== true) return setState("off");
      setEstimatesOn(body.estimatesOn === true);
      const loaded: FormChoices = {
        accounts: body.accounts ?? [],
        subs: body.subs ?? [],
        sellers: body.sellers ?? [],
        me: body.me ?? "",
        inHouseOn: body.inHouseOn === true,
        commissionOn: body.commissionOn === true,
        noChargeOn: body.noChargeOn === true,
      };

      if (editId) {
        const jobResponse = await fetch(`/api/extra-jobs?id=${encodeURIComponent(editId)}`, { cache: "no-store" });
        if (jobResponse.status === 404) return setState("missing");
        const jobBody = (await jobResponse.json()) as { success?: boolean; job?: ExtraJob };
        const job = jobBody.job;
        if (!jobResponse.ok || jobBody.success !== true || !job) throw new Error("failed");
        if (job.status !== "setup") return setState("locked");
        // Whoever and whatever the job already names stays pickable, even if it is no longer on the lists.
        if (job.accountId && !loaded.accounts.some((option) => option.id === job.accountId)) {
          loaded.accounts.unshift({ id: job.accountId, name: job.accountName, subId: job.subId, manager: "", address: "", active: false });
        }
        if (job.subId && !loaded.subs.some((option) => option.id === job.subId)) loaded.subs.unshift({ id: job.subId, name: job.subName });
        if (job.soldBy && !loaded.sellers.includes(job.soldBy)) loaded.sellers.unshift(job.soldBy);
        setJobNumber(job.jobNumber);
        setAccountId(job.accountId);
        setSource(job.source);
        setDescription(job.description);
        setJobDate(job.jobDate);
        setPrice(job.noCharge ? "" : String(job.customerPrice));
        setNoChargeChoice(job.noCharge);
        setHadSale(Boolean(job.saleId));
        setSubId(job.inHouse ? IN_HOUSE_CHOICE : job.subId);
        setSubPay(job.inHouse || job.subPay === null ? "" : String(job.subPay));
        setCrewNames(job.crewNames);
        setSoldBy(job.soldBy);
        setCommissionType(job.commissionType);
        setRecurringStartDate(job.recurringStartDate);
        setRecurringEndDate(job.recurringEndDate);
        setWoNumber(job.woNumber);
        setEstimateNumber(job.estimateNumber);
        setEstimateCount(job.estimates.length);
      } else {
        // Inside the CW Now form the account comes from that form, even one not on this list.
        if (isEmbedded) {
          if (startAccountId && !loaded.accounts.some((option) => option.id === startAccountId)) loaded.accounts.unshift({ id: startAccountId, name: embeddedName, subId: "", manager: "", address: "", active: false });
          setAccountId(startAccountId);
        }
        // The person filling it in is usually the one who sold it.
        if (loaded.sellers.includes(loaded.me)) setSoldBy(loaded.me);
        // Coming from an account page: its usual sub is picked already.
        const start = loaded.accounts.find((option) => option.id === startAccountId);
        if (start && loaded.subs.some((sub) => sub.id === start.subId)) setSubId(start.subId);

        // From a Markate estimate: filled in for a person to check and save. The account only when exactly one matches.
        if (markateId) {
          const fillResponse = await fetch(`/api/markate?extraJob=${encodeURIComponent(markateId)}`, { cache: "no-store" });
          const fillBody = (await fillResponse.json().catch(() => ({}))) as { success?: boolean; prefill?: MarkateFill };
          if (!fillResponse.ok || fillBody.success !== true || !fillBody.prefill) return setState("no-estimate");
          const fill = fillBody.prefill;
          setMarkate(fill);
          if (fill.extraJob) return setState("already-made");
          setDescription(fill.description);
          setPrice(fill.price);
          setEstimateNumber(fill.estimateNumber);
          const matched = loaded.accounts.find((option) => option.id === fill.accountId);
          if (matched) {
            setAccountId(matched.id);
            if (loaded.subs.some((sub) => sub.id === matched.subId)) setSubId(matched.subId);
          }
        }
      }
      setChoices(loaded);
      setState("ready");
    };
    load().catch(() => setState("failed"));
  }, [startAccountId, editId, isEmbedded, embeddedName, markateId]);

  const account = choices?.accounts.find((option) => option.id === accountId) ?? null;
  const inHouse = subId === IN_HOUSE_CHOICE;
  const sub = choices?.subs.find((option) => option.id === subId) ?? null;
  // Before migration 098 there is no choice: the customer pays.
  const noCharge = choices?.noChargeOn === true && noChargeChoice;
  // Before migration 078 there is no choice: every job is One-time. No charge has no commission at all.
  const recurring = !noCharge && choices?.commissionOn === true && commissionType === "recurring";
  const backHref = editId ? `/extra-jobs/${encodeURIComponent(editId)}` : from === "board" ? "/board" : startAccountId ? `/accounts/${encodeURIComponent(startAccountId)}` : "/extra-jobs";

  function pickAccount(picked: AccountChoice) {
    setAccountId(picked.id);
    // The account's usual sub is the likely one; the manager can still change it. In-house, once picked, stays.
    if (!inHouse && choices?.subs.some((option) => option.id === picked.subId)) setSubId(picked.subId);
  }

  async function save(): Promise<ExtraJob | null> {
    const input = {
      accountId: account?.id ?? "",
      accountName: account?.name ?? "",
      source,
      description,
      jobDate,
      // An empty box is "not filled in", not $0. No charge: 0, and no Who sold it.
      customerPrice: noCharge ? 0 : price.trim() === "" ? Number.NaN : Number(price),
      // In-house: no sub and no sub pay; "Who did it" instead.
      subId: inHouse ? "" : (sub?.id ?? ""),
      subName: inHouse ? "" : (sub?.name ?? ""),
      // No charge: a blank Sub pay is kept empty (null), not $0 (migration 099). Customer pays: it is required.
      subPay: inHouse ? 0 : subPay.trim() === "" ? (noCharge ? null : Number.NaN) : Number(subPay),
      inHouse,
      crewNames: inHouse ? crewNames.trim() : "",
      noCharge,
      soldBy: noCharge ? "" : soldBy,
      woNumber: woNumber.trim(),
      ...(estimatesOn ? { estimateNumber: estimateNumber.trim() } : {}),
      commissionType: recurring ? ("recurring" as const) : ("one_time" as const),
      recurringStartDate: recurring ? recurringStartDate : "",
      recurringEndDate: recurring ? recurringEndDate : "",
    };
    const problem = checkNewExtraJob(input);
    if (problem) {
      setError(problem);
      return null;
    }
    setError("");
    setSaving(true);
    try {
      const response = await fetch("/api/extra-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editId ? { action: "update", id: editId, ...input } : { action: "create", ...input, ...(markate ? { markateId: markate.id } : {}) }),
      });
      const body = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string; job?: ExtraJob; emailed?: boolean };
      if (!response.ok || body.success !== true || !body.job) throw new Error(body.error ?? "That did not save. Try again.");
      draft.clear();
      // The job is saved. Now the estimate files, if any; one that fails never undoes the save.
      const notUploaded: string[] = [];
      for (const file of estimateFiles) {
        try {
          await uploadEstimate(body.job.id, file);
        } catch (err) {
          notUploaded.push(`${file.name}: ${err instanceof Error ? err.message : "did not upload"}`);
        }
      }
      if (notUploaded.length > 0) showToast(`Saved. The estimate did not upload (${notUploaded.join("; ")}). Add it on the job's page.`, "bad");
      else if (!isEmbedded) showToast(body.emailed === false ? "Saved. The email to the office did not go out." : CHEER.logged, body.emailed === false ? "bad" : "good");
      if (isEmbedded) {
        setSaving(false);
        return body.job;
      }
      router.push(!editId && returnTo ? returnTo : `/extra-jobs/${body.job.id}`);
      return body.job;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not save. Try again.");
      setSaving(false);
      return null;
    }
  }

  // Inside the CW Now form: that form's button saves, and it follows what is typed.
  useEffect(() => {
    if (embedded) embedded.saveRef.current = save;
  });
  const tellParent = embedded?.onChange;
  useEffect(() => {
    tellParent?.({ description, jobDate, inHouse });
  }, [tellParent, description, jobDate, inHouse]);

  if (isEmbedded) {
    if (state === "loading") return <SkeletonList rows={3} />;
    if (state !== "ready" || !choices) return <ErrorBox title="The extra job form did not load." onRetry={() => window.location.reload()} />;
  }

  const screen = (children: ReactNode) =>
    isEmbedded ? <>{children}</> : (
    <Screen
      title={editId ? `Change extra job${jobNumber ? ` ${jobNumber}` : ""}` : "Extra job"}
      subtitle={editId ? "Its Sale is changed to match." : "Set it up here so it gets paid."}
      backHref={backHref}
      action={
        state === "ready" ? (
          <BigButton busy={saving} busyLabel="Saving…" onClick={() => void save()}>
            {editId ? "Save changes" : "Save extra job"}
          </BigButton>
        ) : undefined
      }
    >
      {children}
    </Screen>
  );

  return screen(
    <>
      {state === "loading" ? (
        <SkeletonList rows={4} />
      ) : state === "off" ? (
        <EmptyState title="Not set up here yet" text="Extra Jobs works once this database has its tables." />
      ) : state === "missing" ? (
        <EmptyState title="That extra job was not found" text="It may have been opened from an old link." />
      ) : state === "locked" ? (
        <EmptyState
          title="This job cannot be changed any more"
          text="A job can be changed only while it is on Set up. This one is done or cancelled."
          action={
            <BigButton kind="second" href={backHref}>
              Back to the job
            </BigButton>
          }
        />
      ) : state === "no-estimate" ? (
        <EmptyState title="This estimate cannot be made into an extra job" text="It may have changed since the Markate check." />
      ) : state === "already-made" ? (
        <EmptyState
          title={`Extra job made: ${markate?.extraJob?.number ?? ""}`}
          text="This estimate already has an extra job."
          action={
            <BigButton kind="second" href={`/extra-jobs/${encodeURIComponent(markate?.extraJob?.id ?? "")}`}>
              Open the job
            </BigButton>
          }
        />
      ) : state === "failed" || !choices ? (
        <ErrorBox title="The form did not load." onRetry={() => window.location.reload()} />
      ) : (
        <div className="ui-stack">
          {editId || isEmbedded ? null : <p className={styles.rule}>{EXTRA_JOBS_RULE}</p>}
          {isEmbedded ? null : <DraftNotice draft={draft} />}
          {markate ? (
            <p className={styles.rule}>
              Filled from Markate {markate.estimateNumber} ({markate.customerName}). The price is before tax. Check it and save.
              {markate.estimateUrl ? (
                <>
                  {" "}
                  <a href={markate.estimateUrl} target="_blank" rel="noopener noreferrer">
                    See the estimate
                  </a>
                </>
              ) : null}
              {account ? "" : " Pick the account below."}
            </p>
          ) : null}

          {isEmbedded ? null : account ? (
            <div className={styles.picked}>
              <span className={styles.pickedText}>
                <span className={styles.pickedLabel}>Account</span>
                <span>{account.name}</span>
                {account.address ? <span className={styles.pickedAddress}>{account.address}</span> : null}
              </span>
              <button type="button" className={styles.changeLink} disabled={saving} onClick={() => setAccountId("")}>
                change
              </button>
            </div>
          ) : (
            <AccountSearch accounts={choices.accounts} disabled={saving} onPick={pickAccount} />
          )}

          {/* Customer pays / No charge to customer (migration 098). No charge: no price, no Who sold it, no Sale. */}
          {choices.noChargeOn ? (
            <div className="ui-field" role="group" aria-label="Does the customer pay?">
              <span className="ui-label">Does the customer pay?</span>
              <div className={styles.two}>
                {[
                  { value: false, label: "Customer pays", hint: "A customer price and a Sale" },
                  { value: true, label: NO_CHARGE_LONG, hint: "No price, no Sale, no commission" },
                ].map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    aria-pressed={noChargeChoice === option.value}
                    disabled={saving}
                    onClick={() => setNoChargeChoice(option.value)}
                    className={`${styles.choice} ${styles.bigChoice}`}
                  >
                    <span className={styles.bigChoiceLabel}>{option.label}</span>
                    <span className={styles.bigChoiceHint}>{option.hint}</span>
                  </button>
                ))}
              </div>
              {noCharge ? (
                <span className="ui-hint">
                  {inHouse ? "Nothing is billed." : "The sub still gets paid: enter the sub pay below, or leave it blank if it is not decided yet."} When it is done, the office is told &quot;No charge&quot; so nobody invoices it.
                  {hadSale ? " Its Sale is cancelled when you save." : ""}
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="ui-field" role="group" aria-label="How it came in">
            <span className="ui-label">How it came in</span>
            <div className={styles.choices}>
              {/* Made by the Markate import: shown, kept unless another is picked. */}
              {source === "markate" ? (
                <button type="button" className={styles.choice} aria-pressed disabled>
                  From Markate
                </button>
              ) : null}
              {SOURCES.map((option) => (
                <button key={option.value} type="button" className={styles.choice} aria-pressed={source === option.value} disabled={saving} onClick={() => setSource(option.value)}>
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <TextAreaField label="What is the job?" hint="What the sub has to do. This prints on the work order." rows={3} maxLength={2000} value={description} disabled={saving} onChange={(event) => setDescription(event.target.value)} />

          <div className={noCharge ? undefined : styles.two}>
            <Field label="Date" type="date" value={jobDate} disabled={saving} onChange={(event) => setJobDate(event.target.value)} />
            {noCharge ? null : <Field label="Customer price ($)" hint={isEmbedded ? "Office only. The sub never sees it." : undefined} type="number" inputMode="decimal" min={0} step="0.01" placeholder="0.00" value={price} disabled={saving} onChange={(event) => setPrice(event.target.value)} />}
          </div>

          <div className={styles.two}>
            <SelectField label="Sub" value={subId} disabled={saving} onChange={(event) => setSubId(event.target.value)}>
              <option value="">Pick the sub</option>
              {/* Our own crew, first and set apart from the subs (migration 067). */}
              {choices.inHouseOn ? (
                <>
                  <option value={IN_HOUSE_CHOICE}>{IN_HOUSE_LONG}</option>
                  <option disabled>──────────</option>
                </>
              ) : null}
              <optgroup label="Subs">
                {choices.subs.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </optgroup>
            </SelectField>
            {inHouse ? (
              <Field label="Who did it" hint="Crew member names. No sub pay for an in-house job." optional maxLength={200} autoComplete="off" value={crewNames} disabled={saving} onChange={(event) => setCrewNames(event.target.value)} />
            ) : (
              <Field label="Sub pay ($)" optional={noCharge} hint={noCharge ? "Optional. Leave blank if it is not decided yet: the office checks with the account manager before paying." : isEmbedded ? "The sub sees this." : undefined} type="number" inputMode="decimal" min={0} step="0.01" placeholder="0.00" value={subPay} disabled={saving} onChange={(event) => setSubPay(event.target.value)} />
            )}
          </div>

          <div className={noCharge ? undefined : styles.two}>
            {noCharge ? null : (
              <SelectField
                label="Who sold it"
                hint={`They get the ${recurring ? "4% recurring" : "10% one-time"} commission. A Sale is created for it.`}
                value={soldBy}
                disabled={saving}
                onChange={(event) => setSoldBy(event.target.value)}
              >
                <option value="">Pick a person</option>
                {choices.sellers.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </SelectField>
            )}
            <Field label="Customer WO #" hint="If the customer has one. It prints on both work order copies." optional maxLength={60} autoComplete="off" value={woNumber} disabled={saving} onChange={(event) => setWoNumber(event.target.value)} />
          </div>

          {/* One-time 10% or Recurring 4% (migration 078). Recurring is paid every month from its start to its end date. */}
          {choices.commissionOn && !noCharge ? (
            <div className="ui-field" role="group" aria-label="Commission">
              <span className="ui-label">Commission</span>
              <span className="ui-hint">One-time: paid once, 10%. Recurring: paid every month from the start date (to the end date, if there is one), 4%.</span>
              <div className={styles.choices}>
                {EXTRA_JOB_COMMISSIONS.map((option) => (
                  <button key={option.value} type="button" className={styles.choice} aria-pressed={commissionType === option.value} disabled={saving} onClick={() => setCommissionType(option.value)}>
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {recurring ? (
            <div className={styles.two}>
              <Field label="Recurring start date" type="date" value={recurringStartDate} disabled={saving} onChange={(event) => setRecurringStartDate(event.target.value)} />
              <Field
                label="Recurring end date (optional – leave blank if ongoing)"
                type="date"
                value={recurringEndDate}
                disabled={saving}
                onChange={(event) => setRecurringEndDate(event.target.value)}
              />
            </div>
          ) : null}

          {estimatesOn ? (
            <div className={styles.two}>
              <Field label="Estimate #" hint="From Markate. Office only." optional maxLength={60} autoComplete="off" value={estimateNumber} disabled={saving || Boolean(markate)} onChange={(event) => setEstimateNumber(event.target.value)} />
              <div className="ui-field">
                <span className="ui-label">Approved estimate</span>
                <span className="ui-hint">
                  Optional. PDF or photo. Office only.{estimateCount > 0 ? ` ${estimateCount} on the job already.` : ""}
                </span>
                <input
                  ref={estimateInput}
                  type="file"
                  accept={ESTIMATE_ACCEPT}
                  multiple
                  hidden
                  onChange={(event) => {
                    const picked = Array.from(event.target.files ?? []);
                    setEstimateFiles((current) => [...current, ...picked]);
                    event.target.value = "";
                  }}
                />
                <div>
                  <BigButton kind="second" icon="camera" disabled={saving} onClick={() => estimateInput.current?.click()}>
                    {estimateFiles.length > 0 || estimateCount > 0 ? "Add another" : "Add estimate"}
                  </BigButton>
                </div>
                {estimateFiles.length > 0 ? (
                  <ul className={styles.pickedFiles} aria-label="Estimate files to upload">
                    {estimateFiles.map((file, index) => (
                      <li key={`${file.name}-${index}`} className={styles.pickedFile}>
                        <span>{file.name}</span>
                        <button type="button" className={styles.changeLink} disabled={saving} aria-label={`Remove ${file.name}`} onClick={() => setEstimateFiles((current) => current.filter((_, at) => at !== index))}>
                          remove
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
          ) : null}

          {error ? <ErrorBox title="Not saved yet." text={error} /> : null}
        </div>
      )}
    </>
  );
}
