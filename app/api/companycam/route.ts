// CompanyCam, for staff (proxy.ts default gate, and a login is checked here).
// Read only on CompanyCam's side. lib/companycam.ts does the calls.
//
// GET  ?street=&zip=&name=      the projects for one job (address first, then name)
// GET  ?project=<id>            that project's photos (small pictures for the form)
// POST { action: "copy", accountId, accountName, projectId, photoIds }
//                               the kept photos copied into our storage, on the account
//                               (a few per call: call again with the rest)
// POST { action: "link", accountId, projectId }
//                               the account's CompanyCam project saved (migration 096)
//
// When the token is missing or CompanyCam fails, the answer says so in plain
// words (success false, configured false / error); nothing else depends on it.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { CompanyCamError, companyCamConfigured, findProjects, projectPhotos } from "@/lib/companycam";
import { COPY_PER_CALL, MAX_KEPT, copyCompanyCamPhotos, linkCompanyCamProject } from "@/lib/pg/companycam-photos";

export const maxDuration = 120;

const clean = (value: unknown, max = 300) => String(value ?? "").trim().slice(0, max);
const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status, ...noStore });
const projectIdOk = (id: string) => /^[A-Za-z0-9_-]{1,64}$/.test(id);
const plain = (error: unknown) => (error instanceof CompanyCamError ? error.message : "CompanyCam did not answer.");

export async function GET(request: NextRequest) {
  if (!(await getAdminIdentity(request))) return refuse("Log in first.", 401);
  if (!companyCamConfigured()) return NextResponse.json({ success: false, configured: false, error: "CompanyCam is not set up yet, add photos by hand." }, noStore);
  const params = request.nextUrl.searchParams;
  try {
    const project = clean(params.get("project"), 64);
    if (project) {
      if (!projectIdOk(project)) return refuse("That CompanyCam project id does not look right.");
      const photos = await projectPhotos(project, MAX_KEPT);
      // Only the small picture goes to the browser; the copy re-reads the full one from CompanyCam.
      return NextResponse.json({ success: true, configured: true, photos: photos.map((photo) => ({ id: photo.id, thumbUrl: photo.thumbUrl, takenAt: photo.takenAt })) }, noStore);
    }
    const match = await findProjects(clean(params.get("street")), clean(params.get("zip"), 10), clean(params.get("name")));
    return NextResponse.json({ success: true, configured: true, match }, noStore);
  } catch (error) {
    console.error("[companycam GET]", error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, configured: true, error: plain(error) }, noStore);
  }
}

export async function POST(request: NextRequest) {
  const identity = await getAdminIdentity(request);
  if (!identity) return refuse("Log in first.", 401);
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const action = clean(body.action);
  const accountId = clean(body.accountId, 200);
  const projectId = clean(body.projectId, 64);
  if (!accountId) return refuse("accountId is required.");
  if (!projectIdOk(projectId)) return refuse("That CompanyCam project id does not look right.");
  try {
    if (action === "link") {
      const kept = await linkCompanyCamProject(accountId, projectId);
      return NextResponse.json({ success: true, kept }, noStore);
    }
    if (action === "copy") {
      if (!companyCamConfigured()) return refuse("CompanyCam is not set up here.", 409);
      const photoIds = (Array.isArray(body.photoIds) ? body.photoIds : []).map((id) => clean(id, 64)).filter(projectIdOk).slice(0, COPY_PER_CALL);
      const result = await copyCompanyCamPhotos({ accountId, accountName: clean(body.accountName), projectId, photoIds, addedBy: clean(identity.name) || "Staff" });
      return NextResponse.json({ success: true, ...result }, noStore);
    }
    return refuse("Nothing asked for.");
  } catch (error) {
    console.error("[companycam POST]", error instanceof Error ? error.message : error);
    return refuse(error instanceof CompanyCamError ? error.message : "The photos did not copy.", 500);
  }
}
