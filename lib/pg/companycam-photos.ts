// CompanyCam photos copied onto an account (Add account from a Markate
// estimate). Each kept photo is downloaded from CompanyCam once and saved in
// our own storage (photos/companycam/<account>/, a 2400px JPEG and a 400px
// small copy), then listed in the photo index on the account, so it shows on
// the account's Photos page. CompanyCam's addresses are never shown to anyone.
// Server only.
//
// The photos are looked up again from CompanyCam by project, so only photos
// that really belong to that project can be copied (the browser only sends ids).

import sharp from "sharp";
import { put } from "@/lib/files";
import { projectPhotos } from "@/lib/companycam";
import { addCopiedPhoto } from "@/lib/photoImport";
import { saveAccountExtras } from "@/lib/pg/account-flow";

/** Photos copied per call; the screen calls again for the rest. */
export const COPY_PER_CALL = 8;
/** The most photos one account can take from CompanyCam on Add account. */
export const MAX_KEPT = 60;
const MAX_BYTES = 30 * 1024 * 1024;

export type CopyResult = { copied: number; already: number; failed: number };

export async function copyCompanyCamPhotos(input: { accountId: string; accountName: string; projectId: string; photoIds: string[]; addedBy: string }): Promise<CopyResult> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error("File storage is not set up here.");
  const wanted = new Set(input.photoIds.slice(0, COPY_PER_CALL));
  const result: CopyResult = { copied: 0, already: 0, failed: 0 };
  if (wanted.size === 0) return result;
  const photos = (await projectPhotos(input.projectId, 500)).filter((photo) => wanted.has(photo.id));
  result.failed += wanted.size - photos.length;
  const safeAccount = encodeURIComponent(input.accountId);
  for (const photo of photos) {
    try {
      const response = await fetch(photo.fullUrl, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`download ${response.status}`);
      const original = Buffer.from(await response.arrayBuffer());
      if (original.length === 0 || original.length > MAX_BYTES) throw new Error("size");
      const full = await sharp(original).rotate().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      const thumb = await sharp(original).rotate().resize({ width: 400, height: 400, fit: "cover" }).jpeg({ quality: 75 }).toBuffer();
      const base = `photos/companycam/${safeAccount}/${encodeURIComponent(photo.id)}`;
      const options = { access: "public", contentType: "image/jpeg", addRandomSuffix: false, allowOverwrite: true } as const;
      const [fullBlob, thumbBlob] = await Promise.all([put(`${base}.jpg`, full, options), put(`${base}-thumb.jpg`, thumb, options)]);
      const added = await addCopiedPhoto(
        `companycam:${input.accountId}:${photo.id}`,
        fullBlob.url,
        thumbBlob.url,
        { accountId: input.accountId, accountName: input.accountName, kind: "Estimate", moment: "", takenOn: "", addedBy: input.addedBy },
        photo.takenAt || null
      );
      if (added) result.copied += 1;
      else result.already += 1;
    } catch (error) {
      console.error("[companycam copy]", photo.id, error instanceof Error ? error.message : error);
      result.failed += 1;
    }
  }
  return result;
}

/** The account's CompanyCam project, so more photos can be brought in later. false = migration 096 has not run. */
export function linkCompanyCamProject(accountId: string, projectId: string): Promise<boolean> {
  return saveAccountExtras(accountId, { companycam_project_id: projectId });
}
