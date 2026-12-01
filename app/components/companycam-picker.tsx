"use client";

// Add account from a Markate estimate: the job's CompanyCam photos.
// Finds the CompanyCam project by the job address, then by the customer name
// (GET /api/companycam). One project: its photos show at once. Several: a
// short list to pick from. None: a note to add photos by hand. Each photo has
// an X to leave it out. Nothing is copied here: when the account is saved,
// copyKeptPhotos() below copies the kept ones into our storage on the account.
// A missing token or a CompanyCam failure only shows a short note.

import { useEffect, useState } from "react";
import { BigButton } from "@/app/ui";

type Project = { id: string; name: string; address: string };
type Photo = { id: string; thumbUrl: string; takenAt: string };

export type CompanyCamChoice = { projectId: string; keptPhotoIds: string[] };

export default function CompanyCamPicker({
  street,
  zip,
  customerName,
  disabled = false,
  onChange,
}: {
  street: string;
  zip: string;
  customerName: string;
  disabled?: boolean;
  onChange: (choice: CompanyCamChoice | null) => void;
}) {
  const [state, setState] = useState<"looking" | "none" | "pick" | "photos" | "off">("looking");
  const [note, setNote] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [removed, setRemoved] = useState<Set<string>>(new Set());

  // Looked up once, with the address and name the estimate filled in.
  useEffect(() => {
    let stop = false;
    const params = new URLSearchParams({ street, zip, name: customerName });
    fetch(`/api/companycam?${params.toString()}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { success?: boolean; configured?: boolean; error?: string; match?: { by: string; projects: Project[] } }) => {
        if (stop) return;
        if (!data.success) {
          setState("off");
          setNote(data.configured === false ? "CompanyCam is not set up yet. Add photos by hand." : `${data.error || "CompanyCam did not answer."} Add photos by hand, or try again later.`);
          return;
        }
        const found = data.match?.projects ?? [];
        if (found.length === 0) setState("none");
        else if (found.length === 1) {
          setProject(found[0]);
          setState("photos");
        } else {
          setProjects(found);
          setState("pick");
        }
      })
      .catch(() => {
        if (stop) return;
        setState("off");
        setNote("CompanyCam did not answer. Add photos by hand, or try again later.");
      });
    return () => {
      stop = true;
    };
    // Only the first fill counts: typing in the address later does not look again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The picked project's photos.
  useEffect(() => {
    if (!project) return;
    let stop = false;
    setPhotos(null);
    setRemoved(new Set());
    fetch(`/api/companycam?project=${encodeURIComponent(project.id)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { success?: boolean; error?: string; photos?: Photo[] }) => {
        if (stop) return;
        if (!data.success) {
          setNote(`${data.error || "The photos did not load."} The project is still linked to the account.`);
          setPhotos([]);
          return;
        }
        setPhotos(data.photos ?? []);
      })
      .catch(() => {
        if (!stop) {
          setNote("The photos did not load. The project is still linked to the account.");
          setPhotos([]);
        }
      });
    return () => {
      stop = true;
    };
  }, [project]);

  useEffect(() => {
    onChange(project ? { projectId: project.id, keptPhotoIds: (photos ?? []).filter((photo) => !removed.has(photo.id)).map((photo) => photo.id) } : null);
    // onChange is the page's setter; only the choice matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, photos, removed]);

  const kept = (photos ?? []).filter((photo) => !removed.has(photo.id));

  return (
    <div className="ui-stack">
      {state === "looking" ? <p className="ui-muted">Looking for this job in CompanyCam…</p> : null}
      {state === "off" ? <p className="ui-muted">{note}</p> : null}
      {state === "none" ? <p className="ui-muted">No CompanyCam project found, add photos by hand.</p> : null}

      {state === "pick" && !project ? (
        <>
          <p className="ui-card-text" style={{ margin: 0 }}>
            CompanyCam has {projects.length} projects that could be this job. Pick one:
          </p>
          {projects.map((option) => (
            <BigButton key={option.id} kind="second" disabled={disabled} onClick={() => setProject(option)}>
              {option.name || "No name"}
              {option.address ? ` · ${option.address}` : ""}
            </BigButton>
          ))}
          <BigButton kind="quiet" disabled={disabled} onClick={() => setState("none")}>
            None of these
          </BigButton>
        </>
      ) : null}

      {project ? (
        <>
          <p className="ui-card-text" style={{ margin: 0 }}>
            <strong>CompanyCam:</strong> {project.name || "No name"}
            {project.address ? ` · ${project.address}` : ""}
          </p>
          {projects.length > 1 ? (
            <BigButton kind="quiet" disabled={disabled} onClick={() => setProject(null)}>
              Pick another project
            </BigButton>
          ) : null}
          {photos === null ? <p className="ui-muted">Loading the photos…</p> : null}
          {photos && photos.length === 0 && !note ? <p className="ui-muted">This project has no photos yet.</p> : null}
          {note && state !== "off" ? <p className="ui-muted">{note}</p> : null}
          {photos && photos.length > 0 ? (
            <>
              <p className="ui-hint" style={{ margin: 0 }}>
                {kept.length} of {photos.length} photo{photos.length === 1 ? "" : "s"} will be copied onto the account when you save. Tap ✕ to leave one out.
              </p>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 8 }}>
                {photos.map((photo) => {
                  const out = removed.has(photo.id);
                  return (
                    <div key={photo.id} style={{ position: "relative", opacity: out ? 0.35 : 1 }}>
                      {/* CompanyCam's small picture, only for choosing: the saved copy lives in our storage. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photo.thumbUrl} alt="CompanyCam photo" loading="lazy" style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: 8, display: "block" }} />
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={out ? "Keep this photo" : "Leave this photo out"}
                        onClick={() =>
                          setRemoved((current) => {
                            const next = new Set(current);
                            if (next.has(photo.id)) next.delete(photo.id);
                            else next.add(photo.id);
                            return next;
                          })
                        }
                        style={{ position: "absolute", top: 4, right: 4, width: 32, height: 32, borderRadius: 16, border: "none", background: "rgba(0,0,0,0.65)", color: "#fff", fontSize: 16, cursor: "pointer" }}
                      >
                        {out ? "↺" : "✕"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/**
 * After the account is saved: the project linked to it, and the kept photos
 * copied (a few per call). Never throws. Returns how many photos did not copy.
 */
export async function copyKeptPhotos(accountId: string, accountName: string, choice: CompanyCamChoice, onProgress?: (done: number, total: number) => void): Promise<number> {
  const post = (body: Record<string, unknown>) =>
    fetch("/api/companycam", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId, projectId: choice.projectId, ...body }) })
      .then((response) => response.json() as Promise<{ success?: boolean; copied?: number; already?: number; failed?: number }>)
      .catch(() => ({ success: false }) as { success?: boolean; copied?: number; already?: number; failed?: number });
  await post({ action: "link" });
  const ids = choice.keptPhotoIds;
  let failed = 0;
  for (let start = 0; start < ids.length; start += 8) {
    const batch = ids.slice(start, start + 8);
    const result = await post({ action: "copy", accountName, photoIds: batch });
    failed += result.success ? (result.failed ?? 0) : batch.length;
    onProgress?.(Math.min(start + batch.length, ids.length), ids.length);
  }
  return failed;
}
