// Email Blast attachment: the file goes straight from the browser to file
// storage (Vercel Blob client upload, like account documents), so it is not
// stopped by the 4.5 MB limit on a request. This route only hands out the
// short-lived upload permission, to staff, for the email-blast folder, for
// one PDF or picture up to 10 MB.

import { NextRequest, NextResponse } from "next/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { getAdminIdentity } from "@/lib/adminSession";
import { BLAST_ATTACHMENT_EXTENSIONS, BLAST_ATTACHMENT_MAX_BYTES, BLAST_ATTACHMENT_TYPES, BLAST_FOLDER } from "@/lib/emailBlast";
import { fileStorageOn, uploadToken } from "@/lib/files";

export async function POST(request: NextRequest) {
  try {
    if (!fileStorageOn()) return NextResponse.json({ error: "File storage is not set up here." }, { status: 500 });
    if (!(await getAdminIdentity(request))) return NextResponse.json({ error: "Staff only." }, { status: 401 });
    const body = (await request.json()) as HandleUploadBody;
    const result = await handleUpload({
      token: uploadToken(),
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith(`${BLAST_FOLDER}/`) || !BLAST_ATTACHMENT_EXTENSIONS.test(pathname)) throw new Error("Use a PDF or a picture (JPG, PNG, GIF, WebP).");
        return { allowedContentTypes: BLAST_ATTACHMENT_TYPES, maximumSizeInBytes: BLAST_ATTACHMENT_MAX_BYTES, addRandomSuffix: true };
      },
    });
    return NextResponse.json(result);
  } catch (error) {
    console.error("[email-blast/upload]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "The file did not upload." }, { status: 400 });
  }
}
