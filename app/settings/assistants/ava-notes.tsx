"use client";

// Settings → Assistants, the Ava card (app/api/ava/notes):
//   My notes       what the person asked Ava to remember (lib/claude/personal.ts):
//                  see them, add one, remove one. Only theirs.
//   Company notes  rules the owner writes for everyone's Ava
//                  (lib/claude/company-notes.ts): the owner adds, edits and
//                  removes them; managers see them, read-only.

import { useCallback, useEffect, useState } from "react";
import { BigButton, Card, EmptyState, ErrorBox, SkeletonList, TextAreaField, showToast } from "@/app/ui";
import { formatCrewDateTime } from "@/lib/crewDateTime";

type CompanyNote = { id: string; text: string; by: string; at: string };
type Data = { mine: string[]; company: CompanyNote[]; isOwner: boolean; maxMine: number; maxCompany: number };

const line = { borderTop: "1px solid var(--ui-line, #ddd)", paddingTop: 8 } as const;

export default function AvaNotes() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [mineText, setMineText] = useState("");
  const [companyText, setCompanyText] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      const response = await fetch("/api/ava/notes", { cache: "no-store" });
      const json = (await response.json().catch(() => ({}))) as Data & { success?: boolean; error?: string };
      if (!response.ok || !json.success) throw new Error(json.error || "Could not load.");
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function post(body: Record<string, unknown>, done: string, busyId: string): Promise<boolean> {
    setBusy(busyId);
    try {
      const response = await fetch("/api/ava/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!response.ok || !json.success) throw new Error(json.error || "That did not save. Try again.");
      showToast(done);
      await load();
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "That did not save. Try again.", "bad");
      return false;
    } finally {
      setBusy("");
    }
  }

  if (error) return <ErrorBox title="Ava's notes did not load" text={error} onRetry={() => void load()} />;
  if (!data) return <SkeletonList />;

  return (
    <>
      <Card title="Ava: my notes" right={<span className="ui-muted">{`${data.mine.length} of ${data.maxMine}`}</span>}>
        <div className="ui-stack">
          <p className="ui-muted">
            Things you asked Ava to remember. She uses them every time you talk to her. Only you see them. You can also say &quot;Remember …&quot; or &quot;Forget …&quot; to Ava.
          </p>
          {data.mine.length === 0 ? <EmptyState title="No notes yet" text="For example: Always show me Greg's stops first." /> : null}
          {data.mine.map((note, index) => (
            <div key={`${index}-${note}`} className="ui-stack" style={line}>
              <p>{note}</p>
              <div className="ui-actions-row">
                <BigButton kind="quiet" busy={busy === `mine-${index}`} disabled={Boolean(busy)} onClick={() => void post({ action: "removeMine", text: note }, "Note removed ✓", `mine-${index}`)}>
                  Remove
                </BigButton>
              </div>
            </div>
          ))}
          <TextAreaField label="New note" value={mineText} maxLength={200} rows={2} onChange={(event) => setMineText(event.target.value)} placeholder="Remember I cover Paramus on Fridays." />
          <div className="ui-actions-row">
            <BigButton
              kind="second"
              busy={busy === "mine-add"}
              disabled={Boolean(busy) || !mineText.trim()}
              onClick={() =>
                void post({ action: "addMine", text: mineText }, "Note kept ✓", "mine-add").then((ok) => {
                  if (ok) setMineText("");
                })
              }
            >
              Add my note
            </BigButton>
          </div>
        </div>
      </Card>

      <Card title="Ava: company notes" right={<span className="ui-muted">{`${data.company.length} of ${data.maxCompany}`}</span>}>
        <div className="ui-stack">
          <p className="ui-muted">
            {data.isOwner
              ? "Rules everyone's Ava follows. Only you can change them. They never override her safety rules (a yes before every change, no deletes, no money for managers)."
              : "Rules the owner wrote for everyone's Ava. Only the owner can change them."}
          </p>
          {data.company.length === 0 ? <EmptyState title="No company notes yet" text={data.isOwner ? "For example: When talking to customers, say 'our team', never 'sub'." : "The owner hasn't written any yet."} /> : null}
          {data.company.map((note) => (
            <div key={note.id} className="ui-stack" style={line}>
              {editing?.id === note.id ? (
                <>
                  <TextAreaField label="Change the note" value={editing.text} maxLength={300} rows={3} onChange={(event) => setEditing({ id: note.id, text: event.target.value })} />
                  <div className="ui-actions-row">
                    <BigButton
                      busy={busy === `edit-${note.id}`}
                      disabled={Boolean(busy) || !editing.text.trim()}
                      onClick={() =>
                        void post({ action: "editCompany", id: note.id, text: editing.text }, "Note changed ✓", `edit-${note.id}`).then((ok) => {
                          if (ok) setEditing(null);
                        })
                      }
                    >
                      Save
                    </BigButton>
                    <BigButton kind="quiet" disabled={Boolean(busy)} onClick={() => setEditing(null)}>
                      Cancel
                    </BigButton>
                  </div>
                </>
              ) : (
                <>
                  <p>{note.text}</p>
                  <p className="ui-muted">
                    {note.by}
                    {note.at ? ` · ${formatCrewDateTime(note.at)}` : ""}
                  </p>
                  {data.isOwner ? (
                    <div className="ui-actions-row">
                      <BigButton kind="second" disabled={Boolean(busy)} onClick={() => setEditing({ id: note.id, text: note.text })}>
                        Edit
                      </BigButton>
                      <BigButton kind="quiet" busy={busy === `remove-${note.id}`} disabled={Boolean(busy)} onClick={() => void post({ action: "removeCompany", id: note.id }, "Note removed ✓", `remove-${note.id}`)}>
                        Remove
                      </BigButton>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ))}
          {data.isOwner ? (
            <>
              <TextAreaField label="New company note" value={companyText} maxLength={300} rows={2} onChange={(event) => setCompanyText(event.target.value)} />
              <div className="ui-actions-row">
                <BigButton
                  kind="second"
                  busy={busy === "company-add"}
                  disabled={Boolean(busy) || !companyText.trim()}
                  onClick={() =>
                    void post({ action: "addCompany", text: companyText }, "Company note added ✓", "company-add").then((ok) => {
                      if (ok) setCompanyText("");
                    })
                  }
                >
                  Add company note
                </BigButton>
              </div>
            </>
          ) : null}
        </div>
      </Card>
    </>
  );
}
