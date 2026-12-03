"use client";

// Photos → Share: send a set of photos (say, one account's complaint photos)
// to a sub, a manager or a customer.
//
// 1. A phone (or Chrome on Windows) that can share files: the photos go as
//    real picture files, with one line "<Account> – <Issue> – <Date>".
// 2. Anything else: a small sheet with Copy links / Email / WhatsApp /
//    Download (a .zip for more than one).
//
// Up to 20 photos at a time. The words can reach a customer, so they never
// say "sub" ("Sub photo" becomes "Team photo").
// Reads the photos' existing addresses only: nothing is saved or changed.

import { useCallback, useState } from "react";
import { BigButton, Sheet, showToast } from "@/app/ui";
import { makeZip } from "@/lib/zipWriter";

export const MAX_SHARE = 20;

export type SharePhoto = {
  id: number;
  store: "blob" | "drive";
  url: string;
  accountName: string;
  kind: string;
  takenAt: string;
  isImage: boolean;
  viaApp?: boolean;
};

/* ---------- words ---------- */

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The issue as a customer may read it: never "sub". */
function issueWords(kind: string): string {
  if (kind === "Sub photo") return "Team photo";
  return kind.replace(/\bsubs?\b/gi, "team");
}

/** "<Account name> – <Issue> – <Date>", leaving out what the photos do not share. */
export function shareLine(photos: SharePhoto[], kindFilter = ""): string {
  const names = [...new Set(photos.map((photo) => photo.accountName.trim()).filter(Boolean))];
  const kinds = [...new Set(photos.map((photo) => photo.kind).filter(Boolean))];
  const issue = kindFilter || (kinds.length === 1 ? kinds[0] : "");
  const times = photos.map((photo) => new Date(photo.takenAt).getTime()).filter((time) => !Number.isNaN(time));
  let date = "";
  if (times.length > 0) {
    const first = shortDate(new Date(Math.min(...times)).toISOString());
    const last = shortDate(new Date(Math.max(...times)).toISOString());
    date = first === last ? first : `${first} to ${last}`;
  }
  const parts = [names.length === 1 ? names[0] : names.length > 1 ? "Photos" : "", issue ? issueWords(issue) : "", date].filter(Boolean);
  return parts.join(" – ") || "Photos";
}

/** The line, then one photo address per line (Copy links, Email, WhatsApp). */
export function shareLinksText(photos: SharePhoto[], kindFilter = ""): string {
  return [shareLine(photos, kindFilter), ...photos.map((photo) => photo.url)].join("\n");
}

export function tooManyText(count: number, more = false): string {
  return `That's ${count}${more ? "+" : ""} photos. You can share up to ${MAX_SHARE} at a time: narrow it with the filters, or tap Select and pick fewer.`;
}

/* ---------- the files ---------- */

function driveId(url: string): string {
  return url.match(/\/d\/([^/?]+)/)?.[1] ?? url.match(/[?&]id=([^&]+)/)?.[1] ?? "";
}

/** Where the full picture can be fetched from, best first. */
function fileSources(photo: SharePhoto): string[] {
  if (photo.store === "drive") {
    const id = driveId(photo.url);
    if (!id) return [];
    return [`/api/photo-index/drive?file=${encodeURIComponent(id)}&s=1600`, `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w1600`];
  }
  if (!photo.isImage) return [photo.url];
  // The file itself; then the app's own (same-site) copy if the store will not hand it over.
  return [photo.url, `/_next/image?url=${encodeURIComponent(photo.url)}&w=1920&q=85`];
}

const EXTENSION: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/avif": "avif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "application/pdf": "pdf",
};

function safeName(text: string): string {
  return (
    text
      .replace(/[^A-Za-z0-9 _-]+/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 40) || "photo"
  );
}

async function fetchOne(photo: SharePhoto, position: number): Promise<File | null> {
  for (const source of fileSources(photo)) {
    try {
      const response = await fetch(source, { cache: "no-store" });
      if (!response.ok) continue;
      const blob = await response.blob();
      if (blob.size === 0 || /text\/html/i.test(blob.type)) continue;
      const type = blob.type || "image/jpeg";
      const day = new Date(photo.takenAt);
      const dayText = Number.isNaN(day.getTime()) ? "" : `-${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
      const name = `${safeName(photo.accountName || "photo")}${dayText}-${position + 1}.${EXTENSION[type] ?? "jpg"}`;
      return new File([blob], name, { type, lastModified: Number.isNaN(day.getTime()) ? Date.now() : day.getTime() });
    } catch {
      // Blocked or no signal: try the next place.
    }
  }
  return null;
}

/** The photos as files, a few at a time. Ones that cannot be fetched are left out. */
async function fetchFiles(photos: SharePhoto[]): Promise<File[]> {
  const files: (File | null)[] = new Array(photos.length).fill(null);
  let next = 0;
  async function worker() {
    while (next < photos.length) {
      const index = next++;
      files[index] = await fetchOne(photos[index], index);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return files.filter((file): file is File => file !== null);
}

function canShareFiles(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function" || typeof navigator.canShare !== "function") return false;
  try {
    return navigator.canShare({ files: [new File(["x"], "test.jpg", { type: "image/jpeg" })] });
  } catch {
    return false;
  }
}

function saveFile(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers: the hidden-box way.
    try {
      const box = document.createElement("textarea");
      box.value = text;
      box.setAttribute("readonly", "");
      box.style.position = "fixed";
      box.style.opacity = "0";
      document.body.appendChild(box);
      box.select();
      const done = document.execCommand("copy");
      box.remove();
      return done;
    } catch {
      return false;
    }
  }
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";
const notAllowed = (error: unknown) => error instanceof DOMException && error.name === "NotAllowedError";

/* ---------- the hook ---------- */

type Pending = { photos: SharePhoto[]; line: string; files: File[] | null };

/**
 * share(photos) does it all; render `sheet` once on the page.
 * kindFilter: the Issue filter that is on, for the line.
 */
export function usePhotoShare(kindFilter = "") {
  const [pending, setPending] = useState<Pending | null>(null);
  const [working, setWorking] = useState<"" | "fetch" | "download">("");

  const share = useCallback(
    async (photos: SharePhoto[], more = false) => {
      if (photos.length === 0) return;
      if (photos.length > MAX_SHARE || more) {
        showToast(tooManyText(photos.length, more), "bad");
        return;
      }
      const line = shareLine(photos, kindFilter);
      const images = photos.filter((photo) => photo.isImage);
      if (!canShareFiles() || images.length === 0) {
        setPending({ photos, line, files: null });
        return;
      }
      setWorking("fetch");
      const files = await fetchFiles(images);
      setWorking("");
      if (files.length === 0 || !navigator.canShare({ files })) {
        setPending({ photos, line, files: null });
        return;
      }
      // Videos / PDFs ride along as links.
      const others = photos.filter((photo) => !photo.isImage).map((photo) => photo.url);
      const text = [line, ...others].join("\n");
      try {
        await navigator.share({ files, text, title: line });
        showToast(files.length < images.length ? `Shared! (${images.length - files.length} could not be added)` : "Shared!");
      } catch (error) {
        if (isAbort(error)) return;
        // Fetching took long enough that the browser wants a fresh tap: the sheet gives one.
        setPending({ photos, line, files: notAllowed(error) ? files : null });
      }
    },
    [kindFilter],
  );

  const close = useCallback(() => setPending(null), []);
  const photos = pending?.photos ?? [];
  const text = pending ? [pending.line, ...photos.map((photo) => photo.url)].join("\n") : "";

  const sheet = (
    <Sheet open={pending !== null} title={`Share ${photos.length} photo${photos.length === 1 ? "" : "s"}`} text={pending?.line} onClose={close}>
      <div className="ph-share-options">
        {pending?.files ? (
          <BigButton
            onClick={() => {
              const files = pending.files ?? [];
              void navigator
                .share({ files, text: pending.line, title: pending.line })
                .then(() => {
                  showToast("Shared!");
                  close();
                })
                .catch((error: unknown) => {
                  if (isAbort(error)) return;
                  showToast("That did not share. Try Copy links or Download.", "bad");
                  setPending((current) => (current ? { ...current, files: null } : current));
                });
            }}
          >
            Share now
          </BigButton>
        ) : null}
        <BigButton
          kind={pending?.files ? "second" : "main"}
          onClick={() => {
            void copyText(text).then((done) => {
              if (done) {
                showToast("Links copied!");
                close();
              } else showToast("Could not copy. Try Email or WhatsApp.", "bad");
            });
          }}
        >
          Copy links
        </BigButton>
        <BigButton
          kind="second"
          onClick={() => {
            window.location.href = `mailto:?subject=${encodeURIComponent(pending?.line ?? "Photos")}&body=${encodeURIComponent(text)}`;
            close();
          }}
        >
          Email
        </BigButton>
        <BigButton
          kind="second"
          onClick={() => {
            window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
            close();
          }}
        >
          WhatsApp
        </BigButton>
        <BigButton
          kind="second"
          busy={working === "download"}
          busyLabel="Getting the photos…"
          onClick={() => {
            if (!pending) return;
            setWorking("download");
            void (async () => {
              try {
                const files = pending.files ?? (await fetchFiles(pending.photos));
                if (files.length === 0) {
                  showToast("The photos could not be downloaded. Try Copy links.", "bad");
                  return;
                }
                if (files.length === 1) saveFile(files[0], files[0].name);
                else {
                  // Names are already numbered (fetchOne), so none hides another in the zip.
                  const zip = await makeZip(files.map((file) => ({ name: file.name, data: file, modified: new Date(file.lastModified) })));
                  saveFile(zip, `${safeName(pending.line)}.zip`);
                }
                const missed = pending.photos.length - files.length;
                showToast(missed > 0 ? `Downloaded! (${missed} could not be added)` : "Downloaded!");
                close();
              } finally {
                setWorking("");
              }
            })();
          }}
        >
          Download{photos.length > 1 ? " (.zip)" : ""}
        </BigButton>
      </div>
    </Sheet>
  );

  return { share, sheet, busy: working === "fetch" };
}
