// Recorder: "Keep the audio" sends the audio straight from the browser to the
// PRIVATE file store (Vercel Blob client upload), so long recordings are not
// stopped by the 4.5 MB request limit. Staff only. Refuses when the private
// store is not connected: recordings never go to the public store. Opened
// later only through /api/files (staff login or a short signed link).

import { NextRequest, NextResponse } from "next/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { getAdminIdentity } from "@/lib/adminSession";
import { privateStoreOn, privateUploadToken } from "@/lib/files";
import { RECORDINGS_FOLDER } from "@/lib/pg/recordings";

const AUDIO_TYPES = ["audio/mp4", "audio/x-m4a", "audio/m4a", "audio/aac", "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/webm", "audio/ogg", "video/mp4", "video/webm"];
const AUDIO_EXTENSIONS = /\.(m4a|mp4|aac|mp3|wav|webm|ogg)$/i;
/** An hour of phone audio is about 30-60 MB. */
const MAX_AUDIO_BYTES = 150 * 1024 * 1024;

export async function POST(request: NextRequest) {
  try {
    if (!privateStoreOn()) return NextResponse.json({ error: "Private file storage is not connected yet." }, { status: 503 });
    if (!(await getAdminIdentity(request))) return NextResponse.json({ error: "Staff only." }, { status: 401 });
    const body = (await request.json()) as HandleUploadBody;
    const result = await handleUpload({
      token: privateUploadToken(),
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith(`${RECORDINGS_FOLDER}/`) || !AUDIO_EXTENSIONS.test(pathname)) throw new Error("That kind of file cannot be kept.");
        return { allowedContentTypes: AUDIO_TYPES, maximumSizeInBytes: MAX_AUDIO_BYTES, addRandomSuffix: true };
      },
    });
    return NextResponse.json(result);
  } catch (error) {
    console.error("[recordings/upload]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "The audio did not upload." }, { status: 400 });
  }
}
