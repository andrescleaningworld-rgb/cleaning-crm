"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { PinSwitch, pinAfterSave, startingPin, usePinInfo, type PinChoice } from "../../components/pin-to-board";
import { BigButton, ErrorBox, Field, Screen, SelectField, SkeletonList, TextAreaField } from "@/app/ui";
import { DraftNotice, useFormDraft } from "@/app/components/form-draft";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import AccountPickerField from "../../components/AccountPickerField";
import { ManagerOptions, useManagerNames } from "../../components/manager-options";
import { pickManager } from "@/lib/managerNames";
import { useVisitTypes } from "@/app/components/use-visit-types";
import { safeReturnTo } from "@/lib/returnTo";

type Account = {
  id?: string;
  accountId?: string;
  accountName?: string;
  manager?: string;
  subcontractor?: string;
};

type AccountsApiResponse = {
  success?: boolean;
  error?: string;
  accounts?: Account[];
  data?: Account[];
};

type SaveVisitResponse = {
  success?: boolean;
  error?: string;
  message?: string;
  /** The new visit's id. */
  id?: string;
  /** 409: the same account, person and day is already saved; error is the question to ask. */
  duplicate?: { visitId: string; completedBy: string; savedAt: string };
};

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

function todayDate() {
  return new Date().toISOString().slice(0, 10);
}

function getLoadedAccounts(data: AccountsApiResponse | Account[]): Account[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.accounts)) return data.accounts;
  if (Array.isArray(data.data)) return data.data;
  return [];
}

function NewVisitPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const accountFromUrl = clean(searchParams.get("account"));
  const accountIdFromUrl = clean(searchParams.get("accountId"));
  // Opened from an account's page or Visits -> "Not visited": back there after Save.
  const returnTo = safeReturnTo(searchParams.get("returnTo"));
  // "Fill in details" on a vehicle stop (Visits -> Vehicle stops to review): the
  // same form, filled in from the stop; Save fills in that auto visit, no new one.
  const reviewVisitId = clean(searchParams.get("review"));
  const dateParam = clean(searchParams.get("date"));
  const dateFromUrl = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : "";
  // "Log follow-up visit" on a new account's step 8 (app/components/follow-up-box.tsx): type
  // Follow-up, the logged-in manager, and after Save the visit finishes step 8 (the account goes live).
  const followUpStep = !reviewVisitId && searchParams.get("followUp") === "1";
  const driverFromUrl = reviewVisitId || followUpStep ? clean(searchParams.get("manager")) : "";
  // The account's manager never replaces the driver of a vehicle stop or the person logging the follow-up.
  const keepManager = Boolean(reviewVisitId) || (followUpStep && Boolean(driverFromUrl));

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(true);

  const [date, setDate] = useState(dateFromUrl || todayDate());
  const [accountName, setAccountName] = useState(accountFromUrl);
  // The picked account's ID: the visit links to the account page.
  const [accountId, setAccountId] = useState(accountIdFromUrl);
  // What is typed on the account ("Andres", "Greg , Andres") starts it; the
  // dropdown shows the listed manager it stands for, and that is what is saved.
  // From a vehicle stop: who was driving; the account's manager never replaces it.
  const [rawManager, setManager] = useState(driverFromUrl);
  const managerList = useManagerNames();
  const manager = managerList.names.includes(rawManager) ? rawManager : pickManager(rawManager, managerList.names) || rawManager;
  const [subcontractor, setSubcontractor] = useState("");
  const [visitType, setVisitType] = useState(followUpStep ? "Follow-up" : "Routine Visit");
  // Settings -> Visit Types.
  const visitTypeOptions = useVisitTypes(visitType);
  const [condition, setCondition] = useState("8");
  const [followUpNeeded, setFollowUpNeeded] = useState("No");
  const [followUpDate, setFollowUpDate] = useState("");
  const [notes, setNotes] = useState("");

  const [saving, setSaving] = useState(false);
  // "Pin to board": starts as Settings says, in the square of the manager who made the visit.
  const { info: pinInfo } = usePinInfo();
  const [pinPicked, setPinPicked] = useState<PinChoice | null>(null);
  const pinChoice = pinPicked ?? startingPin(pinInfo, "visit", manager);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // "Greg already logged a visit here today at 3:42 PM. Save anyway?" (POST /api/visits answers 409).
  const [sameDay, setSameDay] = useState("");
  // Unsaved typing is kept on this computer until Save (app/components/form-draft.tsx).
  const draft = useFormDraft(
    reviewVisitId ? `review-visit:${reviewVisitId}` : `${followUpStep ? "follow-up-visit" : "new-visit"}:${accountIdFromUrl || accountFromUrl}`,
    { date, accountName, accountId, rawManager, subcontractor, visitType, condition, followUpNeeded, followUpDate, notes, pinPicked },
    {
      ready: !loadingAccounts,
      onRestore: (kept) => {
        setDate(kept.date);
        setAccountName(kept.accountName);
        setAccountId(kept.accountId);
        setManager(kept.rawManager);
        setSubcontractor(kept.subcontractor);
        setVisitType(kept.visitType);
        setCondition(kept.condition);
        setFollowUpNeeded(kept.followUpNeeded);
        setFollowUpDate(kept.followUpDate);
        setNotes(kept.notes);
        setPinPicked(kept.pinPicked);
      },
    }
  );

  useEffect(() => {
    async function loadAccounts() {
      try {
        setLoadingAccounts(true);

        const response = await fetchWithTimeout("/api/accounts", {
          method: "GET",
          cache: "no-store",
        });

        const text = await response.text();
        let data: AccountsApiResponse | Account[];

        try {
          data = JSON.parse(text) as AccountsApiResponse | Account[];
        } catch {
          throw new Error("Accounts API did not return valid JSON.");
        }

        if (!response.ok || (!Array.isArray(data) && data.success === false)) {
          throw new Error(
            !Array.isArray(data) && data.error
              ? data.error
              : "Failed to load accounts."
          );
        }

        const loadedAccounts = getLoadedAccounts(data);

        setAccounts(loadedAccounts);

        if (accountFromUrl || accountIdFromUrl) {
          const matchingAccount = loadedAccounts.find((account) => {
            return (
              clean(account.accountName) === accountFromUrl ||
              clean(account.id) === accountIdFromUrl ||
              clean(account.accountId) === accountIdFromUrl
            );
          });

          if (matchingAccount) {
            setAccountName(clean(matchingAccount.accountName));
            setAccountId(clean(matchingAccount.accountId) || clean(matchingAccount.id));
            if (!keepManager) setManager(clean(matchingAccount.manager));
            setSubcontractor(clean(matchingAccount.subcontractor));
          }
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Unknown error loading accounts."
        );
      } finally {
        setLoadingAccounts(false);
      }
    }

    loadAccounts();
  }, [accountFromUrl, accountIdFromUrl, keepManager]);

  const selectedAccount = useMemo(() => {
    return (
      (accountId ? accounts.find((account) => clean(account.accountId) === accountId || clean(account.id) === accountId) : undefined) ??
      accounts.find((account) => clean(account.accountName) === accountName)
    );
  }, [accounts, accountId, accountName]);

  useEffect(() => {
    if (!selectedAccount) return;

    if (!keepManager) setManager(clean(selectedAccount.manager));
    setSubcontractor(clean(selectedAccount.subcontractor));
  }, [selectedAccount, keepManager]);

  async function handleSubmit(event?: React.FormEvent<HTMLFormElement>, saveAnyway = false) {
    event?.preventDefault();

    setSaving(true);
    setMessage("");
    setError("");
    setSameDay("");

    try {
      if (!date) {
        throw new Error("Please enter a visit date.");
      }

      if (!accountName) {
        throw new Error("Please pick the account.");
      }

      const response = await fetchWithTimeout("/api/visits", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({
          date,
          accountId,
          accountName,
          manager,
          subcontractor,
          visitType,
          condition,
          notes,
          followUpNeeded,
          followUpDate,
          ...(reviewVisitId ? { reviewVisitId } : {}),
          ...(saveAnyway ? { saveAnyway: true } : {}),
        }),
      });

      const text = await response.text();
      let data: SaveVisitResponse;

      try {
        data = JSON.parse(text) as SaveVisitResponse;
      } catch {
        throw new Error("Visits API did not return valid JSON while saving.");
      }

      // Already logged today: ask, and save only after Save anyway.
      if (response.status === 409 && data.duplicate) {
        setSameDay(data.error || "A visit for this account, person and day is already saved. Save anyway?");
        return;
      }

      if (!response.ok || data.success === false) {
        throw new Error(data.error || "Failed to save visit.");
      }

      draft.clear();
      await pinAfterSave(pinInfo, "visit", pinChoice, { recordId: clean(data.id), title: [visitType, accountName].filter(Boolean).join(" · "), accountName });

      // Step 8: this visit is the follow-up. The visit is kept even if this part fails
      // (the account page then offers "Visited on <date> — mark follow-up done?").
      let stepNote = "";
      if (followUpStep && accountId) {
        const finish = await fetch("/api/account-flow", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "followUpVisit", accountId, visitId: clean(data.id) }),
        }).catch(() => null);
        const result = finish ? ((await finish.json().catch(() => ({}))) as { success?: boolean; error?: string }) : {};
        stepNote = result.success ? " Follow-up done: the account is live ✓" : ` The visit is saved, but the follow-up step did not finish (${result.error || "no signal"}). Open the account and tap the visit to finish it.`;
      }

      setMessage((data.message || "Visit saved successfully.") + stepNote);

      setTimeout(() => {
        router.push(returnTo || "/visits");
        router.refresh();
      }, stepNote && !stepNote.includes("live ✓") ? 4000 : 700);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error saving visit.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Screen
      title={reviewVisitId ? "Fill in details" : "Add visit"}
      subtitle={
        reviewVisitId
          ? "🚗 From a vehicle stop. Check the account, date and who visited, then add the visit details."
          : "Save an account visit, condition score, notes, and follow-up information."
      }
      backHref={returnTo || "/visits"}
      action={
        <BigButton busy={saving} busyLabel="Saving…" onClick={() => void handleSubmit()}>
          Save visit
        </BigButton>
      }
    >
      {message ? (
        <p className="ui-savestatus ui-savestatus-saved" role="status">
          {message}
        </p>
      ) : null}
      {error ? <ErrorBox title="That did not work." text={error} /> : null}
      {sameDay ? (
        <div className="ui-card" role="alertdialog" aria-label="Visit already logged">
          <p className="ui-card-text ui-strong">{sameDay}</p>
          <div className="ui-actions-row" style={{ marginTop: 12 }}>
            <BigButton busy={saving} busyLabel="Saving…" onClick={() => void handleSubmit(undefined, true)}>
              Save anyway
            </BigButton>
            <BigButton kind="second" disabled={saving} onClick={() => setSameDay("")}>
              Cancel
            </BigButton>
          </div>
        </div>
      ) : null}
      <DraftNotice draft={draft} />

      <form onSubmit={handleSubmit} className="ui-screen-body" noValidate>
        <Field label="Visit date" type="date" value={date} onChange={(event) => setDate(event.target.value)} />

        <AccountPickerField
          label="Account"
          hint={loadingAccounts ? undefined : "Type a few letters, or tap to see every account, then pick it."}
          value={accountName || accountId ? { id: accountId, name: accountName } : null}
          onChange={(next) => {
            setAccountId(next?.id ?? "");
            setAccountName(next?.name ?? "");
          }}
        />

        <SelectField label="Manager / visited by" optional value={manager} onChange={(event) => setManager(event.target.value)}>
          <option value="">{managerList.loading ? "Loading managers…" : "Pick a manager"}</option>
          <ManagerOptions names={managerList.names} current={manager} />
        </SelectField>
        <Field label="Subcontractor" optional value={subcontractor} onChange={(event) => setSubcontractor(event.target.value)} placeholder="Subcontractor" />

        <SelectField label="Visit type" value={visitType} onChange={(event) => setVisitType(event.target.value)}>
          {visitTypeOptions.map((type) => (
            <option key={type}>{type}</option>
          ))}
        </SelectField>

        <SelectField label="Condition score 0-10" value={condition} onChange={(event) => setCondition(event.target.value)}>
          <option value="">Not Scored</option>
          <option value="10">10 - Excellent</option>
          <option value="9">9 - Very Good</option>
          <option value="8">8 - Good</option>
          <option value="7">7 - Needs Attention</option>
          <option value="6">6 - Problem</option>
          <option value="5">5 - High Risk</option>
          <option value="4">4</option>
          <option value="3">3</option>
          <option value="2">2</option>
          <option value="1">1</option>
          <option value="0">0</option>
        </SelectField>

        <SelectField label="Follow-up needed" value={followUpNeeded} onChange={(event) => setFollowUpNeeded(event.target.value)}>
          <option>No</option>
          <option>Yes</option>
        </SelectField>

        <Field label="Follow-up date" optional type="date" value={followUpDate} onChange={(event) => setFollowUpDate(event.target.value)} />

        <TextAreaField
          label="Notes"
          optional
          rows={6}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="Write visit notes, issues found, customer feedback, or follow-up details..."
        />

        <PinSwitch info={pinInfo} type="visit" value={pinChoice} onChange={setPinPicked} disabled={saving} />
      </form>
    </Screen>
  );
}

export default function NewVisitPage() {
  return (
    <Suspense
      fallback={
        <div className="ui-screen">
          <SkeletonList rows={3} />
        </div>
      }
    >
      <NewVisitPageContent />
    </Suspense>
  );
}
