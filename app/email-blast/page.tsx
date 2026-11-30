"use client";

// Email Blast (Office -> Email Blast): one email, with one optional PDF or
// picture, to many accounts at once. Built on the customer check-in: the
// same saved lists, the same sender, the same send history idea
// (app/api/email-blast, lib/pg/email-blast.ts).
//
//   New blast  1. Write: start blank or from a template; type (Promotion /
//                 Service notice); subject, message, attachment.
//              2. Who: All active accounts / By manager / A saved list /
//                 Pick accounts. "Send test to me".
//              3. Check: "This will email X accounts. Send?" with the type,
//                 who is left out and why, and the email. Nothing sends
//                 without this screen.
//   Templates  save, edit, duplicate, delete; "Use" starts a new blast.
//   History    one line per blast: type, template, who, progress
//              ("120 of 300 sent, the rest go out over the next days").
//              Tap one: every email and who was left out. Unsubscribed list.
//
// Staff only (the login). Customer-facing words never say "sub".

import { upload } from "@vercel/blob/client";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import {
  AddButton,
  BigButton,
  Card,
  ConfirmSheet,
  EmptyState,
  ErrorBox,
  Field,
  Screen,
  SearchBar,
  SelectField,
  Sheet,
  SkeletonList,
  StatusPill,
  Tabs,
  TextAreaField,
  showToast,
  type StatusKind,
} from "@/app/ui";
import { ManagerOptions, useManagerNames } from "@/app/components/manager-options";
import { whenText } from "@/app/components/checkins";
import { managerMatches } from "@/lib/managerNames";
import type { CheckinList } from "@/lib/customerCheckin";
import {
  BLAST_ATTACHMENT_EXTENSIONS,
  BLAST_ATTACHMENT_MAX_BYTES,
  BLAST_FOLDER,
  BLAST_KINDS,
  BLAST_PLACEHOLDERS,
  BLAST_STATUS_TEXT,
  BODY_MAX,
  SUBJECT_MAX,
  blastKindText,
  blastProgressText,
  leftoverBrackets,
  sizeText,
  type BlastAttachment,
  type BlastAudience,
  type BlastKind,
  type BlastRecipient,
  type BlastSkip,
  type BlastStatus,
  type BlastSummary,
  type BlastTemplate,
} from "@/lib/emailBlast";

type Tab = "new" | "templates" | "history";
type Step = "write" | "who" | "check";

type Draft = {
  kind: BlastKind;
  subject: string;
  body: string;
  attachment: BlastAttachment | null;
  templateId: number | null;
  templateName: string;
};

const BLANK: Draft = { kind: "promotion", subject: "", body: "", attachment: null, templateId: null, templateName: "" };

type Account = { id: string; name: string; manager: string; status: string; search: string };

type Preview = {
  willSend: { accountId: string; accountName: string; email: string }[];
  skipped: BlastSkip[];
  todayLeft: number | null;
  dailyLimit: number;
  alreadyQueued: number;
  sample: { accountName: string; to: string; subject: string; html: string } | null;
};

const text = (value: unknown) => String(value ?? "").trim();
const isActive = (status: string) => ["active", "active account", "current"].includes(status.toLowerCase());

async function post<T>(body: object): Promise<T> {
  const response = await fetch("/api/email-blast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string } & T;
  if (!response.ok || !data.success) throw new Error(data.error || "That did not work.");
  return data;
}

const draftBody = (d: Draft) => ({ kind: d.kind, subject: d.subject, body: d.body, attachment: d.attachment, templateId: d.templateId, templateName: d.templateName });

/** The reasons, counted: "Unsubscribed: 3 · No email: 2". */
function reasonCounts(skipped: BlastSkip[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const skip of skipped) {
    const key = skip.reason.startsWith("Same email as") ? "Same email as another account" : skip.reason;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

const STATUS_KIND: Record<BlastStatus, StatusKind> = { sent: "done", queued: "waiting", failed: "needs-you", skipped: "off" };

export default function EmailBlastPage() {
  const [tab, setTab] = useState<Tab>("new");
  const [ready, setReady] = useState(true);
  const [templates, setTemplates] = useState<BlastTemplate[]>([]);
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [step, setStep] = useState<Step>("write");
  const [composeKey, setComposeKey] = useState(0);

  const loadTemplates = useCallback(async () => {
    try {
      const response = await fetch("/api/email-blast?view=templates", { cache: "no-store" });
      const data = (await response.json()) as { ready?: boolean; templates?: BlastTemplate[] };
      setReady(data.ready !== false);
      setTemplates(data.templates ?? []);
    } catch {
      setTemplates([]);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first load
    void loadTemplates();
  }, [loadTemplates]);

  function newBlast(from: BlastTemplate | null = null) {
    setDraft(
      from
        ? { kind: from.kind, subject: from.subject, body: from.body, attachment: from.attachment, templateId: from.id, templateName: from.name }
        : BLANK
    );
    setStep("write");
    setComposeKey((k) => k + 1);
    setTab("new");
  }

  return (
    <Screen
      title="Email Blast"
      subtitle="One email to many accounts."
      backHref="/overview"
      addAction={<AddButton onClick={() => newBlast()}>New blast</AddButton>}
    >
      <Tabs
        label="Email Blast"
        tabs={[
          { value: "new", label: "New blast" },
          { value: "templates", label: `Templates (${templates.length})` },
          { value: "history", label: "History" },
        ]}
        value={tab}
        onChange={setTab}
      />
      {!ready ? <ErrorBox title="Not ready yet" text="Email Blast needs migration 094 before anything can be sent." /> : null}

      {tab === "new" ? (
        <Compose
          key={composeKey}
          ready={ready}
          templates={templates}
          draft={draft}
          setDraft={setDraft}
          step={step}
          setStep={setStep}
          onStartFrom={newBlast}
          onTemplatesChanged={loadTemplates}
          onSent={() => setTab("history")}
        />
      ) : tab === "templates" ? (
        <TemplatesTab ready={ready} templates={templates} onChanged={loadTemplates} onUse={newBlast} />
      ) : (
        <HistoryTab />
      )}
    </Screen>
  );
}

/* ---------- the email: type, subject, message, attachment ---------- */

function KindPicker({ value, onChange }: { value: BlastKind; onChange: (kind: BlastKind) => void }) {
  return (
    <fieldset className="ui-stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="ui-strong" style={{ marginBottom: 6 }}>
        Type
      </legend>
      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
        {BLAST_KINDS.map((kind) => (
          <label
            key={kind.value}
            className="ui-card"
            style={{
              cursor: "pointer",
              padding: 14,
              border: value === kind.value ? "3px solid #005bbb" : "1px solid #cbd5e1",
              borderRadius: 14,
              display: "flex",
              gap: 10,
              alignItems: "flex-start",
            }}
          >
            <input type="radio" name="blast-kind" className="h-6 w-6" checked={value === kind.value} onChange={() => onChange(kind.value)} />
            <span>
              <span className="ui-strong" style={{ fontSize: 19 }}>
                {kind.value === "promotion" ? "📣 " : "🛎️ "}
                {kind.label}
              </span>
              <br />
              <span className="ui-muted">{kind.text}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function EmailFields({ draft, setDraft }: { draft: Draft; setDraft: (update: (d: Draft) => Draft) => void }) {
  const bodyId = useId();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  function insert(key: string) {
    const area = document.getElementById(bodyId) as HTMLTextAreaElement | null;
    setDraft((d) => {
      const at = area ? area.selectionStart : d.body.length;
      return { ...d, body: `${d.body.slice(0, at)}${key}${d.body.slice(at)}` };
    });
    area?.focus();
  }

  async function attach(file: File | null) {
    setError("");
    if (!file) return;
    if (!BLAST_ATTACHMENT_EXTENSIONS.test(file.name)) return setError("Use a PDF or a picture (JPG, PNG, GIF, WebP).");
    if (file.size > BLAST_ATTACHMENT_MAX_BYTES) return setError(`That file is ${sizeText(file.size)}. 10 MB at most.`);
    setUploading(true);
    try {
      const safe = file.name.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "") || "file";
      const blob = await upload(`${BLAST_FOLDER}/${safe}`, file, { access: "public", handleUploadUrl: "/api/email-blast/upload", contentType: file.type || undefined });
      setDraft((d) => ({ ...d, attachment: { url: blob.url, name: file.name, type: file.type, size: file.size } }));
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "The file did not upload.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="ui-stack">
      <KindPicker value={draft.kind} onChange={(kind) => setDraft((d) => ({ ...d, kind }))} />
      <Field label="Subject" value={draft.subject} maxLength={SUBJECT_MAX} onChange={(e) => setDraft((d) => ({ ...d, subject: e.target.value }))} />
      <TextAreaField
        label="Message"
        id={bodyId}
        rows={10}
        maxLength={BODY_MAX}
        value={draft.body}
        onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
      />
      <div className="ui-actions-row" style={{ alignItems: "center" }}>
        <span className="ui-muted">Add:</span>
        {BLAST_PLACEHOLDERS.map((p) => (
          <BigButton key={p.key} kind="quiet" onClick={() => insert(p.key)} title={p.text}>
            {p.key}
          </BigButton>
        ))}
      </div>
      <p className="ui-muted">{"{{customer_name}}"} = the contact&apos;s first name (or &quot;there&quot;). {"{{account_name}}"} = the account.</p>

      <div className="ui-stack" style={{ gap: 6 }}>
        <span className="ui-strong">Attachment (optional)</span>
        {draft.attachment ? (
          <div className="ui-actions-row" style={{ alignItems: "center" }}>
            <span>
              📎 {draft.attachment.name} <span className="ui-muted">({sizeText(draft.attachment.size)})</span>
            </span>
            <BigButton kind="quiet" onClick={() => setDraft((d) => ({ ...d, attachment: null }))}>
              Remove
            </BigButton>
          </div>
        ) : (
          <label className="ui-btn ui-btn-second" style={{ cursor: uploading ? "wait" : "pointer", alignSelf: "flex-start" }}>
            {uploading ? "Uploading…" : "📎 Attach a PDF or picture"}
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.gif,.webp,application/pdf,image/*"
              disabled={uploading}
              style={{ display: "none" }}
              onChange={(e) => {
                void attach(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
          </label>
        )}
        {draft.attachment ? <p className="ui-muted">With an attachment, emails go one at a time (a little slower).</p> : null}
        {error ? <ErrorBox title="Not attached" text={error} /> : null}
      </div>
    </div>
  );
}

/* ---------- New blast ---------- */

function Compose({
  ready,
  templates,
  draft,
  setDraft,
  step,
  setStep,
  onStartFrom,
  onTemplatesChanged,
  onSent,
}: {
  ready: boolean;
  templates: BlastTemplate[];
  draft: Draft;
  setDraft: (update: (d: Draft) => Draft) => void;
  step: Step;
  setStep: (step: Step) => void;
  onStartFrom: (template: BlastTemplate | null) => void;
  onTemplatesChanged: () => Promise<void>;
  onSent: () => void;
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [lists, setLists] = useState<CheckinList[]>([]);
  const [loading, setLoading] = useState(true);
  const [audience, setAudience] = useState<BlastAudience>("all");
  const [manager, setManager] = useState("");
  const [listId, setListId] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const { names: managerNames } = useManagerNames();
  const [me, setMe] = useState("");
  const [testing, setTesting] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [accountsRes, listsRes, meRes] = await Promise.all([
          fetch("/api/accounts", { cache: "no-store" }).then((r) => r.json()),
          fetch("/api/customer-checkin?view=lists", { cache: "no-store" }).then((r) => r.json()).catch(() => ({})),
          fetch("/api/email-blast?view=me", { cache: "no-store" }).then((r) => r.json()).catch(() => ({})),
        ]);
        if (!alive) return;
        const raw = (Array.isArray(accountsRes) ? accountsRes : (accountsRes.accounts ?? accountsRes.data ?? [])) as Record<string, unknown>[];
        setAccounts(
          raw
            .map((a) => {
              const id = text(a.accountId ?? a.id);
              const name = text(a.accountName) || id;
              const manager = text(a.manager);
              return { id, name, manager, status: text(a.status), search: `${name} ${manager} ${text(a.address)}`.toLowerCase() };
            })
            .filter((a) => a.id)
            .sort((a, b) => a.name.localeCompare(b.name))
        );
        setLists((listsRes as { lists?: CheckinList[] }).lists ?? []);
        setMe(text((meRes as { email?: string }).email));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const active = useMemo(() => accounts.filter((a) => isActive(a.status)), [accounts]);
  const list = lists.find((l) => String(l.id) === listId) ?? null;
  const chosenIds = useMemo(() => {
    if (audience === "all") return active.map((a) => a.id);
    if (audience === "manager") return manager ? active.filter((a) => managerMatches(a.manager, manager)).map((a) => a.id) : [];
    if (audience === "list") return list ? list.accountIds : [];
    return [...picked];
  }, [audience, active, manager, list, picked]);
  const audienceLabel =
    audience === "all" ? "All active accounts" : audience === "manager" ? `Manager: ${manager}` : audience === "list" ? `List: ${list?.name ?? ""}` : `${picked.size} picked`;

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return active.filter((a) => !term || a.search.includes(term)).slice(0, 300);
  }, [active, search]);

  const wordsOk = draft.subject.trim() !== "" && draft.body.trim() !== "";

  async function sendTest() {
    setTesting(true);
    try {
      const data = await post<{ sentTo: string }>({ action: "test", draft: draftBody(draft), accountIds: chosenIds.slice(0, 50) });
      showToast(`Test sent to ${data.sentTo} ✓`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The test was not sent.", "bad");
    } finally {
      setTesting(false);
    }
  }

  if (step === "check") {
    return (
      <ConfirmStep
        draft={draft}
        accountIds={chosenIds}
        audience={audience}
        audienceLabel={audienceLabel}
        onBack={() => setStep("who")}
        onSent={onSent}
      />
    );
  }

  if (step === "who") {
    const choices: { value: BlastAudience; label: string }[] = [
      { value: "all", label: `All active accounts (${active.length})` },
      { value: "manager", label: "By manager" },
      { value: "list", label: "A saved list" },
      { value: "picked", label: "Pick accounts" },
    ];
    return (
      <div className="ui-stack">
        <h2 className="ui-strong" style={{ fontSize: 22, margin: 0 }}>
          2. Who gets it?
        </h2>
        <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
          {choices.map((choice) => (
            <button
              key={choice.value}
              type="button"
              className={`ui-btn ${audience === choice.value ? "ui-btn-main" : "ui-btn-second"}`}
              aria-pressed={audience === choice.value}
              style={{ minHeight: 64, fontSize: 18 }}
              onClick={() => setAudience(choice.value)}
            >
              {choice.label}
            </button>
          ))}
        </div>

        {audience === "manager" ? (
          <SelectField label="Manager" value={manager} onChange={(e) => setManager(e.target.value)}>
            <option value="">Pick a manager</option>
            <ManagerOptions names={managerNames} />
          </SelectField>
        ) : null}
        {audience === "list" ? (
          lists.length ? (
            <SelectField label="List" value={listId} onChange={(e) => setListId(e.target.value)}>
              <option value="">Pick a list</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.accountIds.length})
                </option>
              ))}
            </SelectField>
          ) : (
            <p className="ui-muted">No saved lists yet. Make them on the Check-ins page (Accounts center → Check-ins).</p>
          )
        ) : null}
        {audience === "picked" ? (
          <div className="ui-stack">
            <SearchBar value={search} onChange={setSearch} label="Find an account" placeholder="Find an account" />
            {loading ? (
              <SkeletonList rows={4} />
            ) : (
              <div style={{ maxHeight: 380, overflow: "auto", border: "1px solid #cbd5e1", borderRadius: 12, padding: 8 }}>
                {shown.map((a) => (
                  <label key={a.id} className="ui-actions-row" style={{ alignItems: "center", gap: 10, padding: "6px 4px" }}>
                    <input
                      type="checkbox"
                      className="h-6 w-6"
                      checked={picked.has(a.id)}
                      onChange={() =>
                        setPicked((current) => {
                          const next = new Set(current);
                          if (next.has(a.id)) next.delete(a.id);
                          else next.add(a.id);
                          return next;
                        })
                      }
                    />
                    <span>
                      <span className="ui-strong">{a.name}</span>
                      {a.manager ? <span className="ui-muted"> · {a.manager}</span> : null}
                    </span>
                  </label>
                ))}
                {shown.length === 0 ? <p className="ui-muted">No accounts match.</p> : null}
              </div>
            )}
            {picked.size ? (
              <BigButton kind="quiet" onClick={() => setPicked(new Set())}>
                Clear ({picked.size})
              </BigButton>
            ) : null}
          </div>
        ) : null}

        <p className="ui-strong" role="status" style={{ fontSize: 20 }}>
          {loading ? "Loading accounts…" : `${chosenIds.length} account${chosenIds.length === 1 ? "" : "s"} picked`}
        </p>
        <p className="ui-muted">Accounts with no email, the same email twice{draft.kind === "promotion" ? ", and anyone who unsubscribed" : ""} are left out. The next screen shows the final count.</p>

        <div className="ui-actions-row">
          <BigButton disabled={!ready || chosenIds.length === 0} onClick={() => setStep("check")}>
            Next: check and send
          </BigButton>
          <BigButton kind="second" busy={testing} busyLabel="Sending…" disabled={!me} onClick={() => void sendTest()}>
            {me ? `Send test to me (${me})` : "Send test to me (no email on file)"}
          </BigButton>
          <BigButton kind="quiet" onClick={() => setStep("write")}>
            Back
          </BigButton>
        </div>
      </div>
    );
  }

  return (
    <div className="ui-stack">
      <h2 className="ui-strong" style={{ fontSize: 22, margin: 0 }}>
        1. Write the email
      </h2>
      <SelectField
        label="Start from"
        value={draft.templateId ? String(draft.templateId) : ""}
        onChange={(e) => onStartFrom(templates.find((t) => String(t.id) === e.target.value) ?? null)}
      >
        <option value="">Blank</option>
        {templates.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name} ({blastKindText(t.kind)})
          </option>
        ))}
      </SelectField>
      <EmailFields draft={draft} setDraft={setDraft} />
      <div className="ui-actions-row">
        <BigButton disabled={!wordsOk} onClick={() => setStep("who")}>
          Next: who gets it
        </BigButton>
        <BigButton kind="second" disabled={!ready || !wordsOk} onClick={() => setSaveOpen(true)}>
          Save as template
        </BigButton>
      </div>
      <SaveTemplateSheet
        open={saveOpen}
        draft={draft}
        templates={templates}
        onClose={() => setSaveOpen(false)}
        onSaved={async (id, name) => {
          setSaveOpen(false);
          setDraft((d) => ({ ...d, templateId: id, templateName: name }));
          await onTemplatesChanged();
        }}
      />
    </div>
  );
}

/** Save the email as a new template, or over the one it started from. */
function SaveTemplateSheet({
  open,
  draft,
  templates,
  onClose,
  onSaved,
}: {
  open: boolean;
  draft: Draft;
  templates: BlastTemplate[];
  onClose: () => void;
  onSaved: (id: number, name: string) => Promise<void>;
}) {
  const from = templates.find((t) => t.id === draft.templateId) ?? null;
  const [name, setName] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    setName(from ? from.name : "");
    setOverwrite(Boolean(from));
    setError("");
  }, [open, from]);
  async function save() {
    setBusy(true);
    setError("");
    try {
      const data = await post<{ id: number }>({ action: "saveTemplate", id: overwrite && from ? from.id : null, name, draft: draftBody(draft) });
      showToast("Template saved ✓");
      await onSaved(data.id, name.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "The template was not saved.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      open={open}
      title="Save as template"
      onClose={onClose}
      busy={busy}
      actions={
        <BigButton busy={busy} busyLabel="Saving…" disabled={!name.trim()} onClick={() => void save()}>
          Save template
        </BigButton>
      }
    >
      <div className="ui-stack">
        {from ? (
          <label className="ui-actions-row" style={{ alignItems: "center", gap: 8 }}>
            <input type="checkbox" className="h-6 w-6" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
            <span>Change &quot;{from.name}&quot; (untick to save a new one)</span>
          </label>
        ) : null}
        <Field label="Template name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        {error ? <ErrorBox title="Not saved" text={error} /> : null}
      </div>
    </Sheet>
  );
}

/** 3. "This will email X accounts. Send?" Nothing is sent without this screen. */
function ConfirmStep({
  draft,
  accountIds,
  audience,
  audienceLabel,
  onBack,
  onSent,
}: {
  draft: Draft;
  accountIds: string[];
  audience: BlastAudience;
  audienceLabel: string;
  onBack: () => void;
  onSent: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);
  const [result, setResult] = useState<{ total: number; sent: number; failed: number; queued: number; skipped: number } | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const data = await post<Preview>({ action: "preview", accountIds, draft: draftBody(draft) });
        if (alive) setPreview(data);
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "The check did not load.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [accountIds, draft]);

  async function send() {
    setSending(true);
    setError("");
    try {
      const data = await post<{ total: number; sent: number; failed: number; queued: number; skipped: number }>({
        action: "send",
        accountIds,
        draft: draftBody(draft),
        audience,
        audienceLabel,
      });
      setResult(data);
      showToast(`${data.sent} sent${data.queued ? `, ${data.queued} wait for the next days` : ""}${data.failed ? `, ${data.failed} failed` : ""}`, data.failed ? "bad" : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Nothing was sent.");
    } finally {
      setSending(false);
    }
  }

  if (result) {
    return (
      <Card title="Sent ✓">
        <div className="ui-stack">
          <p className="ui-strong" style={{ fontSize: 22 }}>
            {blastProgressText(result)}.
          </p>
          {result.skipped ? <p className="ui-muted">{result.skipped} left out (see History).</p> : null}
          <BigButton onClick={onSent}>See History</BigButton>
        </div>
      </Card>
    );
  }

  const count = preview?.willSend.length ?? 0;
  const roomToday = preview?.todayLeft === null || !preview ? count : Math.max(0, preview.todayLeft - preview.alreadyQueued);
  const now = Math.min(count, roomToday);
  const later = count - now;
  // A template's [DATE], [WEATHER], [YOUR MESSAGE]… still not filled in.
  const brackets = leftoverBrackets(draft.subject, draft.body);

  return (
    <div className="ui-stack">
      <h2 className="ui-strong" style={{ fontSize: 22, margin: 0 }}>
        3. Check and send
      </h2>
      {brackets.length ? (
        <div
          role="alert"
          style={{ background: "#fef3c7", border: "2px solid #d97706", borderRadius: 12, padding: "12px 14px", color: "#78350f", fontSize: 17 }}
        >
          <strong>⚠️ Fill these in before sending:</strong> {brackets.join(", ")}
          <br />
          Customers would see them exactly like that. Tap <strong>Back</strong> twice to fix the message.
        </div>
      ) : null}
      {error ? <ErrorBox title="Not sent" text={error} /> : null}
      {!preview && !error ? <SkeletonList rows={3} /> : null}
      {preview ? (
        <>
          <Card title={count === 1 ? "This will email 1 account. Send?" : `This will email ${count} accounts. Send?`}>
            <div className="ui-stack">
              <p>
                <StatusPill kind={draft.kind === "service" ? "waiting" : "done"}>{blastKindText(draft.kind)}</StatusPill>{" "}
                <span className="ui-muted">
                  {draft.kind === "service" ? "No Unsubscribe link. Goes to everyone picked." : "With an Unsubscribe link."}
                </span>
              </p>
              <p className="ui-card-text">
                <span className="ui-strong">Subject:</span> {draft.subject}
                <br />
                <span className="ui-strong">To:</span> {audienceLabel}
                {draft.templateName ? (
                  <>
                    <br />
                    <span className="ui-strong">Template:</span> {draft.templateName}
                  </>
                ) : null}
                {draft.attachment ? (
                  <>
                    <br />
                    <span className="ui-strong">Attachment:</span> 📎 {draft.attachment.name}
                  </>
                ) : null}
              </p>
              {count > 0 ? (
                <p className="ui-card-text">
                  {later > 0
                    ? `${now} go out now. ${later} wait and go out by themselves over the next days (${preview.dailyLimit} a day).`
                    : count === 1
                      ? "It goes out now."
                      : "They all go out now."}
                  {preview.alreadyQueued > 0 ? ` ${preview.alreadyQueued} from an earlier blast are still waiting and go first.` : ""}
                </p>
              ) : (
                <p className="ui-card-text">Nobody to send to: every account was left out.</p>
              )}
              {preview.skipped.length ? (
                <div className="ui-stack">
                  <p className="ui-strong">{preview.skipped.length} left out:</p>
                  <ul className="ui-card-text" style={{ margin: 0, paddingLeft: 18 }}>
                    {reasonCounts(preview.skipped).map(([reason, n]) => (
                      <li key={reason}>
                        {reason}: {n}
                      </li>
                    ))}
                  </ul>
                  <div>
                    <BigButton kind="quiet" onClick={() => setShowSkipped((v) => !v)}>
                      {showSkipped ? "Hide them" : "Show them"}
                    </BigButton>
                  </div>
                  {showSkipped ? (
                    <ul className="ui-card-text" style={{ margin: 0, paddingLeft: 18, maxHeight: 220, overflow: "auto" }}>
                      {preview.skipped.map((skip) => (
                        <li key={skip.accountId}>
                          <span className="ui-strong">{skip.accountName}</span> — {skip.reason}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
              <div className="ui-actions-row">
                <BigButton busy={sending} busyLabel="Sending…" disabled={count === 0} onClick={() => void send()}>
                  {brackets.length
                    ? `Send anyway, with ${brackets.join(", ")} (${count})`
                    : count === 1
                      ? "Yes, send to 1 account"
                      : `Yes, send to ${count} accounts`}
                </BigButton>
                <BigButton kind="second" disabled={sending} onClick={onBack}>
                  Back
                </BigButton>
              </div>
            </div>
          </Card>
          {preview.sample ? (
            <>
              <p className="ui-muted">
                What {preview.sample.accountName} gets (to {preview.sample.to}):
              </p>
              <iframe
                title="Email preview"
                srcDoc={preview.sample.html}
                sandbox=""
                style={{ width: "100%", height: 520, border: "1px solid #cbd5e1", borderRadius: 12, background: "#ffffff" }}
              />
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/* ---------- Templates ---------- */

function TemplatesTab({ ready, templates, onChanged, onUse }: { ready: boolean; templates: BlastTemplate[]; onChanged: () => Promise<void>; onUse: (t: BlastTemplate) => void }) {
  const [editing, setEditing] = useState<{ id: number | null; name: string; draft: Draft } | null>(null);
  const [deleting, setDeleting] = useState<BlastTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!editing) return;
    setBusy(true);
    setError("");
    try {
      await post({ action: "saveTemplate", id: editing.id, name: editing.name, draft: draftBody(editing.draft) });
      showToast("Template saved ✓");
      setEditing(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The template was not saved.");
    } finally {
      setBusy(false);
    }
  }

  async function duplicate(t: BlastTemplate) {
    try {
      await post({ action: "duplicateTemplate", id: t.id });
      showToast("Copy made ✓");
      await onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The copy was not made.", "bad");
    }
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    try {
      await post({ action: "deleteTemplate", id: deleting.id });
      showToast("Template deleted");
      setDeleting(null);
      await onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Not deleted.", "bad");
    } finally {
      setBusy(false);
    }
  }

  const open = (t: BlastTemplate | null) => {
    setError("");
    setEditing(
      t
        ? { id: t.id, name: t.name, draft: { kind: t.kind, subject: t.subject, body: t.body, attachment: t.attachment, templateId: t.id, templateName: t.name } }
        : { id: null, name: "", draft: BLANK }
    );
  };

  return (
    <div className="ui-stack">
      <div>
        <BigButton kind="second" disabled={!ready} onClick={() => open(null)}>
          + New template
        </BigButton>
      </div>
      {templates.length === 0 ? (
        <EmptyState title="No templates yet" text="Save an email as a template to use it again." />
      ) : (
        templates.map((t) => (
          <Card key={t.id} title={t.name} right={<StatusPill kind={t.kind === "service" ? "waiting" : "done"}>{blastKindText(t.kind)}</StatusPill>}>
            <div className="ui-stack">
              <p className="ui-card-text">
                {t.subject || <span className="ui-muted">No subject</span>}
                {t.attachment ? <span className="ui-muted"> · 📎 {t.attachment.name}</span> : null}
              </p>
              <div className="ui-actions-row">
                <BigButton onClick={() => onUse(t)}>Use</BigButton>
                <BigButton kind="second" onClick={() => open(t)}>
                  Edit
                </BigButton>
                <BigButton kind="second" onClick={() => void duplicate(t)}>
                  Duplicate
                </BigButton>
                <BigButton kind="quiet" onClick={() => setDeleting(t)}>
                  Delete
                </BigButton>
              </div>
            </div>
          </Card>
        ))
      )}

      <Sheet
        open={editing !== null}
        title={editing?.id ? "Edit template" : "New template"}
        onClose={() => setEditing(null)}
        busy={busy}
        actions={
          <BigButton busy={busy} busyLabel="Saving…" disabled={!editing?.name.trim()} onClick={() => void save()}>
            Save template
          </BigButton>
        }
      >
        {editing ? (
          <div className="ui-stack">
            <Field label="Template name" value={editing.name} maxLength={80} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            <EmailFields draft={editing.draft} setDraft={(update) => setEditing((current) => (current ? { ...current, draft: update(current.draft) } : current))} />
            {error ? <ErrorBox title="Not saved" text={error} /> : null}
          </div>
        ) : null}
      </Sheet>

      <ConfirmSheet
        open={deleting !== null}
        title="Delete this template?"
        text={`"${deleting?.name ?? ""}" goes. Blasts already sent from it stay in History.`}
        confirmLabel="Delete template"
        busy={busy}
        busyLabel="Deleting…"
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

/* ---------- History ---------- */

type Detail = { blast: BlastSummary; recipients: BlastRecipient[]; skipped: BlastSkip[]; sample: { subject: string; html: string } };

function HistoryTab() {
  const [blasts, setBlasts] = useState<BlastSummary[] | null>(null);
  const [unsubscribed, setUnsubscribed] = useState<{ accountId: string; accountName: string; email: string; at: string }[]>([]);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      const [history, unsub] = await Promise.all([
        fetch("/api/email-blast?view=history", { cache: "no-store" }).then((r) => r.json()),
        fetch("/api/email-blast?view=unsubscribed", { cache: "no-store" }).then((r) => r.json()),
      ]);
      setBlasts((history as { blasts?: BlastSummary[] }).blasts ?? []);
      setUnsubscribed((unsub as { accounts?: typeof unsubscribed }).accounts ?? []);
    } catch {
      setError("History did not load.");
      setBlasts([]);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first load
    void load();
  }, [load]);

  useEffect(() => {
    if (openId === null) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear the last one while the next loads
    setDetail(null);
    fetch(`/api/email-blast?blast=${openId}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((data: Detail & { success?: boolean }) => {
        if (alive && data.success) setDetail(data);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [openId]);

  if (blasts === null) return <SkeletonList rows={4} />;
  return (
    <div className="ui-stack">
      {error ? <ErrorBox title="Not loaded" text={error} onRetry={() => void load()} /> : null}
      {blasts.length === 0 ? (
        <EmptyState title="No blasts yet" text="Blasts you send show here." />
      ) : (
        blasts.map((b) => (
          <Card key={b.id} title={b.subject || "(no subject)"} onClick={() => setOpenId(b.id)} right={<StatusPill kind={b.queued ? "waiting" : b.failed ? "needs-you" : "done"}>{b.queued ? "Sending" : "Done"}</StatusPill>}>
            <p className="ui-card-text">
              <span className="ui-strong">{blastKindText(b.kind)}</span>
              {b.templateName ? ` · Template: ${b.templateName}` : " · No template"}
              {b.attachmentName ? ` · 📎 ${b.attachmentName}` : ""}
              <br />
              {whenText(b.createdAt)} · {b.createdBy || "Office"} · {b.audienceLabel}
              <br />
              <span className="ui-strong">{blastProgressText(b)}</span>
              {b.skipped ? ` · ${b.skipped} left out` : ""}
            </p>
          </Card>
        ))
      )}

      <details>
        <summary className="ui-strong" style={{ cursor: "pointer" }}>
          Unsubscribed from promotions ({unsubscribed.length})
        </summary>
        {unsubscribed.length ? (
          <ul className="ui-card-text" style={{ paddingLeft: 18 }}>
            {unsubscribed.map((u) => (
              <li key={u.accountId}>
                <span className="ui-strong">{u.accountName}</span> · {u.email} · {whenText(u.at)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="ui-muted">Nobody yet.</p>
        )}
        <p className="ui-muted">They still get service notices, check-ins and complaint emails.</p>
      </details>

      <Sheet open={openId !== null} title="Blast" onClose={() => setOpenId(null)}>
        {!detail ? (
          <SkeletonList rows={3} />
        ) : (
          <div className="ui-stack">
            <p className="ui-card-text">
              <span className="ui-strong">{detail.blast.subject}</span>
              <br />
              {blastKindText(detail.blast.kind)}
              {detail.blast.templateName ? ` · Template: ${detail.blast.templateName}` : ""} · {whenText(detail.blast.createdAt)} · {detail.blast.createdBy}
              <br />
              {blastProgressText(detail.blast)}
            </p>
            <ul className="ui-card-text" style={{ margin: 0, paddingLeft: 0, listStyle: "none", maxHeight: 320, overflow: "auto" }}>
              {detail.recipients.map((r) => (
                <li key={r.id} style={{ padding: "4px 0", borderBottom: "1px solid #e2e8f0" }}>
                  <StatusPill kind={STATUS_KIND[r.status]}>{BLAST_STATUS_TEXT[r.status]}</StatusPill> <span className="ui-strong">{r.accountName}</span>{" "}
                  <span className="ui-muted">
                    {r.email}
                    {r.sentAt ? ` · ${whenText(r.sentAt)}` : ""}
                    {r.error ? ` · ${r.error}` : ""}
                  </span>
                </li>
              ))}
            </ul>
            {detail.skipped.length ? (
              <details>
                <summary className="ui-muted" style={{ cursor: "pointer" }}>
                  Left out when sent ({detail.skipped.length})
                </summary>
                <ul className="ui-card-text" style={{ paddingLeft: 18 }}>
                  {detail.skipped.map((s) => (
                    <li key={s.accountId}>
                      <span className="ui-strong">{s.accountName}</span> — {s.reason}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            <p className="ui-muted">The message (names filled in for each account):</p>
            <iframe title="Blast email" srcDoc={detail.sample.html} sandbox="" style={{ width: "100%", height: 420, border: "1px solid #cbd5e1", borderRadius: 12, background: "#ffffff" }} />
          </div>
        )}
      </Sheet>
    </div>
  );
}
