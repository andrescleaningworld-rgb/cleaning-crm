// Server-only Postgres queries for CW Now's crew problem reports
// (hub_issues + hub_photos) and crew supply orders (supply_orders,
// supply_order_lines, supply_items). The names still say "Team Hub": these
// tables and helpers came from the old Team Hub crew app, which CW Now
// replaced. Team Hub itself (sites, crews, workers, runs, rounds,
// libraries) was removed in Dec 2026; its tables are dropped by
// db/migrations/112_drop_team_hub.sql. Nothing here reads those tables.
//
// CW Now rows carry crew_link_account_id + the typed reporter_name. Rows
// left from the Team Hub era (with a site_id, no crew_link_account_id) are
// kept in the tables as history and are not listed.
import { getSql } from "@/lib/db";
import { TEAM_HUB_TIMEZONE } from "@/lib/teamHubTimezone";

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

// ─── supply_items (the products crews can order) ────────────────────────

export type SupplyLibraryItem = {
  id: number;
  name: string;
  unit: string;
  sortOrder: number;
  active: boolean;
  equipmentPartId: string | null;
};

export async function listSupplyItemsLibrary(activeOnly: boolean): Promise<SupplyLibraryItem[]> {
  const sql = getSql();
  const rows = activeOnly
    ? await sql`SELECT * FROM supply_items WHERE active = true ORDER BY sort_order ASC, name ASC`
    : await sql`SELECT * FROM supply_items ORDER BY sort_order ASC, name ASC`;
  return rows.map((r) => {
    const row = r as Record<string, unknown>;
    return {
      id: row.id as number,
      name: row.name as string,
      unit: row.unit as string,
      sortOrder: row.sort_order as number,
      active: row.active as boolean,
      equipmentPartId: (row.equipment_part_id as string | null) ?? null,
    };
  });
}

// ─── hub_issues (CW Now "Report a problem") ─────────────────────────────

export const TEAM_HUB_ISSUE_CATEGORIES = ["restroom", "trash", "damage", "leak", "access", "supplies", "safety", "other"] as const;
export type TeamHubIssueCategory = (typeof TEAM_HUB_ISSUE_CATEGORIES)[number];

export type TeamHubIssue = {
  id: number;
  // Crew Link rows (docs/crew-link-spec.md) have no Team Hub site/crew —
  // they carry crewLinkAccountId + the typed reporterName instead.
  siteId: number | null;
  crewId: number | null;
  crewLinkAccountId: string | null;
  reporterName: string | null;
  workerId: number | null;
  // Team Hub worker's first name, or the Crew Link reporter's typed name.
  workerFirstName: string | null;
  category: TeamHubIssueCategory;
  note: string;
  // SHARED TRANSLATION (docs/team-hub-spec.md §12) — both null until the
  // async translation (fired from the route, after the row is created)
  // completes; null also means "translation failed," not "empty."
  noteEnglish: string | null;
  noteLanguage: string | null;
  status: "open" | "resolved";
  runId: number | null;
  complaintId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  photos: string[];
};

function rowToIssue(row: Record<string, unknown>): TeamHubIssue {
  return {
    id: row.id as number,
    siteId: (row.site_id as number | null) ?? null,
    crewId: (row.crew_id as number | null) ?? null,
    crewLinkAccountId: (row.crew_link_account_id as string | null) ?? null,
    reporterName: (row.reporter_name as string | null) ?? null,
    workerId: (row.worker_id as number | null) ?? null,
    workerFirstName: (row.worker_first_name as string | null) ?? (row.reporter_name as string | null) ?? null,
    category: row.category as TeamHubIssueCategory,
    note: (row.note as string) ?? "",
    noteEnglish: (row.note_english as string | null) ?? null,
    noteLanguage: (row.note_language as string | null) ?? null,
    status: row.status as TeamHubIssue["status"],
    runId: (row.run_id as number | null) ?? null,
    complaintId: (row.complaint_id as string | null) ?? null,
    createdAt: toIso(row.created_at),
    resolvedAt: row.resolved_at ? toIso(row.resolved_at) : null,
    photos: [],
  };
}

// Fills in the async translation (see the type comment above) once
// lib/translate.ts's call resolves — called from the route and not awaited,
// so a slow/failed translation never delays the crew's "Send" response.
export async function setTeamHubIssueNoteTranslation(issueId: number, noteEnglish: string, noteLanguage: string): Promise<void> {
  const sql = getSql();
  await sql`UPDATE hub_issues SET note_english = ${noteEnglish}, note_language = ${noteLanguage} WHERE id = ${issueId}`;
}

export async function setTeamHubIssueStatus(issueId: number, status: "open" | "resolved"): Promise<TeamHubIssue | null> {
  const sql = getSql();
  const rows =
    status === "resolved"
      ? await sql`UPDATE hub_issues SET status = 'resolved', resolved_at = now() WHERE id = ${issueId} RETURNING *`
      : await sql`UPDATE hub_issues SET status = 'open', resolved_at = NULL WHERE id = ${issueId} RETURNING *`;
  return rows.length > 0 ? rowToIssue(rows[0] as Record<string, unknown>) : null;
}

// Manual-only linkage (admin pastes in the complaint id after saving it
// through the existing /complaints/new flow — see docs/team-hub-spec.md
// Phase 4: this never auto-creates a complaint or touches the sub score).
export async function setTeamHubIssueComplaintId(issueId: number, complaintId: string): Promise<TeamHubIssue | null> {
  const sql = getSql();
  const rows = await sql`UPDATE hub_issues SET complaint_id = ${complaintId} WHERE id = ${issueId} RETURNING *`;
  return rows.length > 0 ? rowToIssue(rows[0] as Record<string, unknown>) : null;
}

// ─── hub_photos ─────────────────────────────────────────────────────────
// parent_id isn't an FK (see §7 of the spec) — every caller must already
// know parentId belongs to the right owner (crew/site) before calling this;
// nothing here re-validates that.

export type TeamHubPhotoParentType = "issue" | "run_item" | "round_check" | "handoff" | "request_completion";

export async function addTeamHubPhoto(input: {
  parentType: TeamHubPhotoParentType;
  parentId: number;
  blobUrl: string;
  workerId: number | null;
}): Promise<void> {
  const sql = getSql();
  await sql`
    INSERT INTO hub_photos (parent_type, parent_id, blob_url, worker_id)
    VALUES (${input.parentType}, ${input.parentId}, ${input.blobUrl}, ${input.workerId})
  `;
}

export async function getTeamHubPhotosForParents(parentType: TeamHubPhotoParentType, parentIds: number[]): Promise<Map<number, string[]>> {
  const map = new Map<number, string[]>();
  if (parentIds.length === 0) return map;
  const sql = getSql();
  const rows = await sql`
    SELECT parent_id, blob_url FROM hub_photos
    WHERE parent_type = ${parentType} AND parent_id = ANY(${parentIds})
    ORDER BY created_at ASC
  `;
  for (const r of rows) {
    const row = r as Record<string, unknown>;
    const parentId = row.parent_id as number;
    if (!map.has(parentId)) map.set(parentId, []);
    map.get(parentId)!.push(row.blob_url as string);
  }
  return map;
}

// ─── supply_orders / supply_order_lines (Phase 4: "Order supplies") ──────

export type TeamHubSupplyOrderStatus = "new" | "ordered" | "delivered" | "cancelled";

export type TeamHubSupplyOrderLine = { itemId: number; itemName: string; unit: string; qty: number; equipmentPartId: string | null };

export type TeamHubSupplyOrder = {
  id: number;
  // See TeamHubIssue: Crew Link rows have no site/crew.
  siteId: number | null;
  crewId: number | null;
  crewLinkAccountId: string | null;
  reporterName: string | null;
  workerId: number | null;
  workerFirstName: string | null;
  status: TeamHubSupplyOrderStatus;
  note: string;
  // SHARED TRANSLATION (docs/team-hub-spec.md §12) — see the matching
  // TeamHubIssue fields' comment; same null-until-translated contract.
  noteEnglish: string | null;
  noteLanguage: string | null;
  // Crew Link only: "Other supplies not on the list" — free text as the
  // crew typed it (not translated). Null when left empty / Team Hub orders.
  otherItems: string | null;
  createdAt: string;
  updatedAt: string;
  lines: TeamHubSupplyOrderLine[];
};

function rowToSupplyOrder(row: Record<string, unknown>): TeamHubSupplyOrder {
  return {
    id: row.id as number,
    siteId: (row.site_id as number | null) ?? null,
    crewId: (row.crew_id as number | null) ?? null,
    crewLinkAccountId: (row.crew_link_account_id as string | null) ?? null,
    reporterName: (row.reporter_name as string | null) ?? null,
    workerId: (row.worker_id as number | null) ?? null,
    workerFirstName: (row.worker_first_name as string | null) ?? (row.reporter_name as string | null) ?? null,
    status: row.status as TeamHubSupplyOrderStatus,
    note: (row.note as string) ?? "",
    noteEnglish: (row.note_english as string | null) ?? null,
    noteLanguage: (row.note_language as string | null) ?? null,
    otherItems: (row.other_items as string | null) ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    lines: [],
  };
}

// Fills in the async translation (route-driven, same pattern as
// setTeamHubIssueNoteTranslation) once lib/translate.ts's call resolves.
export async function setTeamHubSupplyOrderNoteTranslation(orderId: number, noteEnglish: string, noteLanguage: string): Promise<void> {
  const sql = getSql();
  await sql`UPDATE supply_orders SET note_english = ${noteEnglish}, note_language = ${noteLanguage} WHERE id = ${orderId}`;
}

async function getSupplyOrderLines(orderIds: number[]): Promise<Map<number, TeamHubSupplyOrderLine[]>> {
  const map = new Map<number, TeamHubSupplyOrderLine[]>();
  if (orderIds.length === 0) return map;
  const sql = getSql();
  const rows = await sql`
    SELECT sol.order_id, sol.item_id, si.name AS item_name, si.unit, sol.qty, si.equipment_part_id
    FROM supply_order_lines sol
    JOIN supply_items si ON si.id = sol.item_id
    WHERE sol.order_id = ANY(${orderIds})
    ORDER BY si.sort_order ASC, si.name ASC
  `;
  for (const r of rows) {
    const row = r as Record<string, unknown>;
    const orderId = row.order_id as number;
    const line: TeamHubSupplyOrderLine = {
      itemId: row.item_id as number,
      itemName: row.item_name as string,
      unit: row.unit as string,
      qty: row.qty as number,
      equipmentPartId: (row.equipment_part_id as string | null) ?? null,
    };
    if (!map.has(orderId)) map.set(orderId, []);
    map.get(orderId)!.push(line);
  }
  return map;
}

// Admin: one order by id (the printable order page).
export async function getSupplyOrderById(orderId: number): Promise<TeamHubSupplyOrder | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT so.*
    FROM supply_orders so
    WHERE so.id = ${orderId}
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  const order = rowToSupplyOrder(rows[0] as Record<string, unknown>);
  const linesByOrderId = await getSupplyOrderLines([order.id]);
  order.lines = linesByOrderId.get(order.id) ?? [];
  return order;
}

// ─── Crew Link orders + problems (docs/crew-link-spec.md) ───────────────
// Crew Link reuses supply_orders / hub_issues / hub_photos (approved plan):
// rows carry crew_link_account_id + the typed reporter_name and have no
// site/crew/worker. They show in the staff queue, the badges and the
// account's CW Now card.

export async function createCrewLinkIssue(input: {
  accountId: string;
  reporterName: string;
  category: TeamHubIssueCategory;
  note: string;
}): Promise<TeamHubIssue> {
  if (!TEAM_HUB_ISSUE_CATEGORIES.includes(input.category)) {
    throw new Error("Invalid category.");
  }
  const note = input.note.trim().slice(0, 2000);
  const reporterName = input.reporterName.trim().slice(0, 80);
  const sql = getSql();
  const rows = await sql`
    INSERT INTO hub_issues (crew_link_account_id, reporter_name, category, note)
    VALUES (${input.accountId}, ${reporterName}, ${input.category}, ${note})
    RETURNING *
  `;
  return rowToIssue(rows[0] as Record<string, unknown>);
}

// Crew Link has no per-crew picker: the catalog is every active supply item.
export async function createCrewLinkSupplyOrder(input: {
  accountId: string;
  reporterName: string;
  note: string;
  otherItems: string;
  lines: { itemId: number; qty: number }[];
}): Promise<TeamHubSupplyOrder> {
  const catalog = await listSupplyItemsLibrary(true);
  const byId = new Map(catalog.map((item) => [item.id, item]));
  const lines = input.lines
    .filter((l) => Number.isInteger(l.itemId) && byId.has(l.itemId) && Number.isInteger(l.qty) && l.qty > 0)
    .map((l) => ({ itemId: l.itemId, qty: Math.min(l.qty, 999) }));
  // An order can be only write-ins, but it can't be empty.
  const otherItems = input.otherItems.trim().slice(0, 1000);
  if (lines.length === 0 && !otherItems) {
    throw new Error("Add at least one item, or write in other supplies, before sending.");
  }

  const note = input.note.trim().slice(0, 1000);
  const reporterName = input.reporterName.trim().slice(0, 80);
  const sql = getSql();
  const rows = await sql`
    INSERT INTO supply_orders (crew_link_account_id, reporter_name, note, other_items)
    VALUES (${input.accountId}, ${reporterName}, ${note}, ${otherItems || null})
    RETURNING *
  `;
  const order = rowToSupplyOrder(rows[0] as Record<string, unknown>);
  for (const line of lines) {
    await sql`INSERT INTO supply_order_lines (order_id, item_id, qty) VALUES (${order.id}, ${line.itemId}, ${line.qty})`;
  }
  order.lines = lines.map((l) => {
    const item = byId.get(l.itemId)!;
    return { itemId: l.itemId, itemName: item.name, unit: item.unit, qty: l.qty, equipmentPartId: item.equipmentPartId };
  });
  return order;
}

export async function listCrewLinkSupplyOrdersForAccount(accountId: string, limit = 200): Promise<TeamHubSupplyOrder[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT * FROM supply_orders WHERE crew_link_account_id = ${accountId}
    ORDER BY created_at DESC LIMIT ${limit}
  `;
  const orders = rows.map((r) => rowToSupplyOrder(r as Record<string, unknown>));
  const linesByOrderId = await getSupplyOrderLines(orders.map((o) => o.id));
  for (const order of orders) order.lines = linesByOrderId.get(order.id) ?? [];
  return orders;
}

// Office "Submitted" page: every Crew Link supply request (or one account's),
// newest first. Team Hub orders (with a site) are not included.
export async function listCrewLinkSupplyOrders(accountId?: string, limit = 200): Promise<TeamHubSupplyOrder[]> {
  const sql = getSql();
  const rows = accountId
    ? await sql`
        SELECT * FROM supply_orders WHERE crew_link_account_id = ${accountId}
        ORDER BY created_at DESC LIMIT ${limit}
      `
    : await sql`
        SELECT * FROM supply_orders WHERE crew_link_account_id IS NOT NULL
        ORDER BY created_at DESC LIMIT ${limit}
      `;
  const orders = rows.map((r) => rowToSupplyOrder(r as Record<string, unknown>));
  const linesByOrderId = await getSupplyOrderLines(orders.map((o) => o.id));
  for (const order of orders) order.lines = linesByOrderId.get(order.id) ?? [];
  return orders;
}

// The Crew Link supply requests with these ids (for "Share selected").
export async function getCrewLinkSupplyOrdersByIds(ids: number[]): Promise<TeamHubSupplyOrder[]> {
  if (ids.length === 0) return [];
  const sql = getSql();
  const rows = await sql`
    SELECT * FROM supply_orders WHERE id = ANY(${ids}) AND crew_link_account_id IS NOT NULL
  `;
  const orders = rows.map((r) => rowToSupplyOrder(r as Record<string, unknown>));
  const linesByOrderId = await getSupplyOrderLines(orders.map((o) => o.id));
  for (const order of orders) order.lines = linesByOrderId.get(order.id) ?? [];
  return orders;
}

export async function listCrewLinkIssuesForAccount(accountId: string, limit = 200): Promise<TeamHubIssue[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT * FROM hub_issues WHERE crew_link_account_id = ${accountId}
    ORDER BY created_at DESC LIMIT ${limit}
  `;
  const issues = rows.map((r) => rowToIssue(r as Record<string, unknown>));
  const photosByIssueId = await getTeamHubPhotosForParents("issue", issues.map((i) => i.id));
  for (const issue of issues) issue.photos = photosByIssueId.get(issue.id) ?? [];
  return issues;
}

// ─── Staff queue: open CW Now problems and supply orders ────────────────
// Each row carries its account id (crew_link_account_id) so the caller can
// attach account names via lib/teamHubAccountLookup.ts.

export type TeamHubQueueSource = "team-hub" | "crew-link";
export type TeamHubQueueIssue = TeamHubIssue & { accountId: string; siteLabel: string; crewName: string; source: TeamHubQueueSource };
export type TeamHubQueueOrder = TeamHubSupplyOrder & { accountId: string; siteLabel: string; crewName: string; source: TeamHubQueueSource };

function queueFields(row: Record<string, unknown>) {
  return {
    accountId: row.crew_link_account_id as string,
    siteLabel: "Crew Link",
    crewName: "Crew Link",
    source: "crew-link" as TeamHubQueueSource,
  };
}

export async function listOpenTeamHubIssuesAcrossSites(limit = 200): Promise<TeamHubQueueIssue[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT i.*
    FROM hub_issues i
    WHERE i.status = 'open' AND i.crew_link_account_id IS NOT NULL
    ORDER BY i.created_at DESC
    LIMIT ${limit}
  `;
  const issues = rows.map((r) => {
    const row = r as Record<string, unknown>;
    return { ...rowToIssue(row), ...queueFields(row) };
  });
  const photosByIssueId = await getTeamHubPhotosForParents("issue", issues.map((i) => i.id));
  for (const issue of issues) issue.photos = photosByIssueId.get(issue.id) ?? [];
  return issues;
}

export async function listOpenTeamHubSupplyOrdersAcrossSites(limit = 200): Promise<TeamHubQueueOrder[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT so.*
    FROM supply_orders so
    WHERE so.status IN ('new', 'ordered') AND so.crew_link_account_id IS NOT NULL
    ORDER BY so.created_at DESC
    LIMIT ${limit}
  `;
  const orders = rows.map((r) => {
    const row = r as Record<string, unknown>;
    return { ...rowToSupplyOrder(row), ...queueFields(row) };
  });
  const linesByOrderId = await getSupplyOrderLines(orders.map((o) => o.id));
  for (const order of orders) order.lines = linesByOrderId.get(order.id) ?? [];
  return orders;
}

// Accounts Center badge: open CW Now problem count per account, for every
// account with at least one open problem.
export async function getOpenTeamHubIssueCountsByAccount(): Promise<Map<string, number>> {
  const sql = getSql();
  const rows = await sql`
    SELECT i.crew_link_account_id AS account_id, COUNT(*)::int AS n
    FROM hub_issues i
    WHERE i.status = 'open' AND i.crew_link_account_id IS NOT NULL
    GROUP BY i.crew_link_account_id
  `;
  const map = new Map<string, number>();
  for (const r of rows) {
    const row = r as Record<string, unknown>;
    map.set(row.account_id as string, row.n as number);
  }
  return map;
}

// One account's Crew Link supply requests between two days (both included),
// newest first — the supplies part of the account report (Share Report).
export async function listCrewLinkSupplyOrdersForReport(accountId: string, startDay: string, endDay: string, limit = 200): Promise<TeamHubSupplyOrder[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT * FROM supply_orders
    WHERE crew_link_account_id = ${accountId}
      AND created_at >= (${startDay}::date::timestamp AT TIME ZONE ${TEAM_HUB_TIMEZONE})
      AND created_at < ((${endDay}::date + 1)::timestamp AT TIME ZONE ${TEAM_HUB_TIMEZONE})
    ORDER BY created_at DESC LIMIT ${limit}
  `;
  const orders = rows.map((r) => rowToSupplyOrder(r as Record<string, unknown>));
  const linesByOrderId = await getSupplyOrderLines(orders.map((o) => o.id));
  for (const order of orders) order.lines = linesByOrderId.get(order.id) ?? [];
  return orders;
}
