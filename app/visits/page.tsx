"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { parseISO, toISO } from "@/lib/dateUtils";
import {
  BigButton,
  Card,
  CardList,
  Counts,
  EmptyState,
  ErrorBox,
  Field,
  LABELS,
  MoreMenu,
  Screen,
  SearchBar,
  SelectField,
  Sheet,
  SkeletonList,
  StatusPill,
  Tips,
  showToast,
  type StatusKind,
} from "@/app/ui";
import AccountLink from "../components/AccountLink";
import { AccountScopeBar, useAccountScope } from "../components/account-scope";
import { managerMatches } from "@/lib/managerNames";
import { useManagerNames } from "../components/manager-options";
import { useLastVisits } from "../components/last-visited";
import RoutePlannerSheet, { type PlannerMode } from "../routes/planner-sheet";
import { withReturnTo } from "@/lib/returnTo";
import type { VisitFilterAccount, VisitFilterSub } from "@/lib/pg/visits";
import type { VehicleStop } from "@/lib/pg/visit-review";

type Visit = {
  id?: string;
  accountId?: string;
  accountName?: string;
  date?: string;
  visitType?: string;
  manager?: string;
  subcontractor?: string;
  /** The sub the account had on the visit date (by sub ID, migration 086). "" = none saved. */
  subId?: string;
  condition?: string | number;
  followUpNeeded?: string;
  followUpDate?: string;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
  /** Linked to a Bouncie vehicle stop: the 🚗 "From vehicle" tag. */
  fromVehicle?: boolean;
  /** "Auto" = made by a Bouncie stop (in this list only once confirmed with Fill in details), "Manual" = typed in. */
  source?: string;
};

/** Filter and sort -> Sort. "entered" (the default) = newest entered first. */
type VisitSort = "entered" | "date" | "account";

/** Filter and sort -> Source. "" = all visits. */
type SourceFilter = "" | "vehicle" | "review" | "deleted";

/** Visits -> Source -> Deleted visits (owner): a visit removed with Delete visit (migration 116). */
type DeletedVisit = { id: string; accountId: string; accountName: string; date: string; completedBy: string; deletedAt: string; deletedBy: string; reason: string };

/** Arrival time as the office reads it (Eastern). */
function formatTime(value: string): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
}

function formatMinutes(minutes: number | null): string {
  if (minutes === null) return "Not known";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} hr${rest ? ` ${rest} min` : ""}`;
}

type VisitsApiResponse = {
  success?: boolean;
  error?: string;
  visits?: Visit[];
  data?: Visit[];
};

function pad(n: number) { return String(n).padStart(2, "0"); }

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

// visit.date / visit.followUpDate come back as plain "YYYY-MM-DD" strings —
// parsed via the shared parseISO() (local Date components) rather than
// new Date(str), which JS treats as UTC midnight and would shift the date
// back a day for anyone in a US timezone. Any other format (unexpected, but
// defensive) falls back to generic Date parsing rather than failing outright.
function toISODate(value: unknown): string {
  const text = clean(value);
  if (!text) return "";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(text) ? parseISO(text) : new Date(text);
  return Number.isNaN(d.getTime()) ? "" : toISO(d);
}

/** A time as Eastern "YYYYMMDDHHmmss" (the same form as the time in a visit ID). */
function easternStamp(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    })
      .formatToParts(d)
      .map((part) => [part.type, part.value])
  );
  return `${p.year}${p.month}${p.day}${p.hour}${p.minute}${p.second}`;
}

/**
 * When a visit was saved in the CRM, as Eastern "YYYYMMDDHHmmss", for "Newest entered first".
 * - Bouncie visit: when someone confirmed it (Fill in details writes a full time into Updated At).
 * - Typed-in visit: the time in its ID (VISIT-20261208163913), when that ID's day is its Created day.
 * - Otherwise its Created day, else its visit date (old rows with no Created time). Ties: later in sheet order first.
 */
function enteredKey(visit: Visit): string {
  const created = toISODate(visit.createdAt);
  const updated = clean(visit.updatedAt);
  if (visit.source === "Auto" && /T\d{2}:/.test(updated)) {
    const confirmed = easternStamp(updated);
    if (confirmed) return confirmed;
  }
  const fromId = /^VISIT-(\d{14})(?:-\d{1,2})?$/.exec(clean(visit.id))?.[1];
  if (fromId && created && `${fromId.slice(0, 4)}-${fromId.slice(4, 6)}-${fromId.slice(6, 8)}` === created) return fromId;
  const day = created || toISODate(visit.date);
  return day ? `${day.replace(/-/g, "")}000000` : "";
}

function formatDate(value: unknown): string {
  const text = clean(value);
  if (!text) return "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? parseISO(text) : new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function conditionKind(value: unknown): StatusKind {
  const text = clean(value);
  const score = Number(text);
  if (!text || Number.isNaN(score)) return "off";
  if (score >= 8) return "done";
  if (score >= 7) return "waiting";
  return "needs-you";
}

const PAGE_SIZE = 50;

function deriveStatus(visit: Visit): "Visited" | "Scheduled" | "Missed" {
  const iso = toISODate(visit.date);
  if (!iso) return "Visited";
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  if (iso > todayStr) return "Scheduled";
  if (clean(visit.condition)) return "Visited";
  return "Missed";
}

function getLoadedVisits(data: VisitsApiResponse | Visit[]): Visit[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.visits)) return data.visits;
  if (Array.isArray(data.data)) return data.data;
  return [];
}

export default function VisitsPage() {
  const [allVisits, setVisits] = useState<Visit[]>([]);
  // Opened from an account's page (?accountId=): only that account's visits, with a way back.
  const scope = useAccountScope();
  const visits = useMemo(() => (scope.active ? allVisits.filter((visit) => scope.matches(visit.accountId, visit.accountName)) : allVisits), [allVisits, scope]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [search, setSearch] = useState("");
  // Plan my route (today) / Plan my week: the Routes planner in a panel (app/routes/planner-sheet.tsx).
  const [planner, setPlanner] = useState<PlannerMode | null>(null);
  // Redesign: the big counts are filters.
  const [quick, setQuick] = useState<"all" | "month" | "follow-up">("all");
  const [filterAccount, setFilterAccount] = useState("");
  const [filterSub, setFilterSub] = useState("");
  const [filterManager, setFilterManager] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortBy, setSortBy] = useState<VisitSort>("entered");
  // Source: every visit, visits linked to a Bouncie stop, or the vehicle stops waiting for review.
  const [filterSource, setFilterSource] = useState<SourceFilter>("");
  const reviewOn = filterSource === "review";
  const deletedOn = filterSource === "deleted";
  // Layout only: filters open in a sheet, and the list shows 50 at a time.
  const [showFilters, setShowFilters] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    async function loadVisits() {
      try {
        setLoading(true);
        setError("");
        const response = await fetch("/api/visits", { method: "GET", cache: "no-store" });
        const text = await response.text();
        let data: VisitsApiResponse | Visit[];
        try {
          data = JSON.parse(text) as VisitsApiResponse | Visit[];
        } catch {
          throw new Error("Visits API did not return valid JSON.");
        }
        if (!response.ok || (!Array.isArray(data) && data.success === false)) {
          throw new Error(
            !Array.isArray(data) && data.error ? data.error : "Failed to load visits."
          );
        }
        setVisits(getLoadedVisits(data));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unknown error loading visits.");
        setVisits([]);
      } finally {
        setLoading(false);
      }
    }
    loadVisits();
  }, []);

  // Deleted visits (owner only; anyone else gets 403 and never sees the choice): to open and restore.
  const [deletedVisits, setDeletedVisits] = useState<DeletedVisit[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/visits?deleted=1", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<{ success?: boolean; deleted?: DeletedVisit[] }>) : null))
      .then((data) => {
        if (!cancelled && data?.success) setDeletedVisits(data.deleted ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Vehicle stops to review: Bouncie auto visits waiting for a person (lib/pg/visit-review.ts).
  // They count nowhere else on this page until someone taps Fill in details.
  const [allStops, setStops] = useState<VehicleStop[]>([]);
  const [stopsError, setStopsError] = useState("");
  const loadStops = useCallback(async () => {
    try {
      const response = await fetch("/api/visits/review", { cache: "no-store" });
      const data = (await response.json()) as { success?: boolean; error?: string; stops?: VehicleStop[] };
      if (!response.ok || !data.success) throw new Error(data.error || "The vehicle stops did not load.");
      setStops(data.stops ?? []);
      setStopsError("");
    } catch (err) {
      setStopsError(err instanceof Error ? err.message : "The vehicle stops did not load.");
    }
  }, []);
  useEffect(() => {
    void loadStops();
  }, [loadStops]);
  const stops = useMemo(() => (scope.active ? allStops.filter((stop) => scope.matches(stop.accountId, stop.accountName)) : allStops), [allStops, scope]);
  // Back from Fill in details (or a shared link): ?source=review / ?source=vehicle.
  useEffect(() => {
    const source = new URLSearchParams(window.location.search).get("source");
    if (source === "review" || source === "vehicle") setFilterSource(source);
  }, []);

  const uniqueAccounts = useMemo(
    () => [...new Set(visits.map((v) => clean(v.accountName)).filter(Boolean))].sort(),
    [visits],
  );
  // The Subcontractor filter. Visits do not store a sub, so it goes by each
  // account's sub now, by sub ID (two subs share the contact name Giovanna):
  // the Sub Center's list, active first, A to Z (GET /api/visits?filters=1).
  const [filterLists, setFilterLists] = useState<{ subs: VisitFilterSub[]; accounts: VisitFilterAccount[] } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/visits?filters=1", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { success?: boolean; subs?: VisitFilterSub[]; accounts?: VisitFilterAccount[] }) => {
        if (alive && data.success) setFilterLists({ subs: data.subs ?? [], accounts: data.accounts ?? [] });
      })
      .catch(() => null);
    return () => {
      alive = false;
    };
  }, []);
  const activeSubs = useMemo(() => (filterLists?.subs ?? []).filter((s) => s.active), [filterLists]);
  const inactiveSubs = useMemo(() => (filterLists?.subs ?? []).filter((s) => !s.active), [filterLists]);
  // A visit's account: by its account ID, else by a name only one account has (the same rule as AccountLink).
  const accountOfVisit = useMemo(() => {
    const byId = new Map<string, VisitFilterAccount>();
    const byName = new Map<string, VisitFilterAccount | null>();
    for (const account of filterLists?.accounts ?? []) {
      byId.set(account.id, account);
      const key = account.name.toLowerCase();
      byName.set(key, byName.has(key) ? null : account);
    }
    return (visit: Visit) => byId.get(clean(visit.accountId)) ?? byName.get(clean(visit.accountName).toLowerCase()) ?? null;
  }, [filterLists]);
  // The Manager filter: the active managers on the Staff list. Old visits keep the
  // name they were saved with; "Andres" is found under Andrés, "Drew/Greg" under both.
  const uniqueManagers = useManagerNames().names;

  const thisMonthPrefix = toISO(new Date()).slice(0, 7);
  const needsFollowUp = (visit: Visit) => {
    const val = clean(visit.followUpNeeded).toLowerCase();
    return val === "yes" || val === "true" || val === "needed";
  };

  const filteredVisits = useMemo(() => {
    const term = search.toLowerCase().trim();
    const filtered = visits.filter((visit) => {
      const iso = toISODate(visit.date);
      if (quick === "month" && !iso.startsWith(thisMonthPrefix)) return false;
      if (quick === "follow-up" && !needsFollowUp(visit)) return false;
      if (filterSource === "vehicle" && !visit.fromVehicle) return false;
      if (filterAccount && clean(visit.accountName) !== filterAccount) return false;
      // The sub saved on the visit; a visit with none saved goes by the account's sub now.
      if (filterSub && (clean(visit.subId) || accountOfVisit(visit)?.subId) !== filterSub) return false;
      if (filterManager && !managerMatches(visit.manager, filterManager)) return false;
      if (filterStatus && deriveStatus(visit) !== filterStatus) return false;
      if (dateFrom && iso && iso < dateFrom) return false;
      if (dateTo && iso && iso > dateTo) return false;
      if (term) {
        return (
          clean(visit.accountName).toLowerCase().includes(term) ||
          clean(visit.accountId).toLowerCase().includes(term) ||
          clean(visit.manager).toLowerCase().includes(term) ||
          clean(visit.subcontractor).toLowerCase().includes(term) ||
          clean(visit.visitType).toLowerCase().includes(term) ||
          clean(visit.notes).toLowerCase().includes(term)
        );
      }
      return true;
    });

    if (sortBy === "entered") {
      // Newest entered first; same key (or none): later in sheet order first.
      const order = new Map(visits.map((visit, index) => [visit, index]));
      return filtered
        .map((visit) => ({ visit, key: enteredKey(visit), index: order.get(visit) ?? 0 }))
        .sort((a, b) => (a.key === b.key ? b.index - a.index : a.key > b.key ? -1 : 1))
        .map(({ visit }) => visit);
    }
    return [...filtered].sort((a, b) => {
      if (sortBy === "account") {
        return clean(a.accountName).localeCompare(clean(b.accountName));
      }
      const da = toISODate(a.date);
      const db = toISODate(b.date);
      if (da === db) return 0;
      return da > db ? -1 : 1;
    });
  }, [visits, search, filterAccount, filterSub, filterManager, filterStatus, dateFrom, dateTo, sortBy, quick, thisMonthPrefix, accountOfVisit, filterSource]);

  // Source "Vehicle stops to review": the stops, with the same Account,
  // Subcontractor, Completed by (= who was driving), date, search and sort
  // filters. Status does not apply (nothing has been filled in yet).
  // `stopsFor(false)` skips Completed by, for the manager chips' counts.
  const stopsFor = useCallback(
    (withManager: boolean) => {
      const term = search.toLowerCase().trim();
      const list = stops.filter((stop) => {
        if (filterAccount && stop.accountName !== filterAccount) return false;
        if (filterSub && accountOfVisit({ accountId: stop.accountId, accountName: stop.accountName })?.subId !== filterSub) return false;
        if (withManager && filterManager && !managerMatches(stop.driver, filterManager)) return false;
        if (dateFrom && stop.date && stop.date < dateFrom) return false;
        if (dateTo && stop.date && stop.date > dateTo) return false;
        if (term && ![stop.accountName, stop.accountId, stop.driver, stop.vehicle].some((value) => value.toLowerCase().includes(term))) return false;
        return true;
      });
      return sortBy === "account" ? [...list].sort((a, b) => a.accountName.localeCompare(b.accountName)) : list;
    },
    [stops, search, filterAccount, filterSub, filterManager, dateFrom, dateTo, sortBy, accountOfVisit]
  );
  const filteredStops = useMemo(() => stopsFor(true), [stopsFor]);
  const stopsAnyManager = useMemo(() => stopsFor(false), [stopsFor]);

  // Status "Not visited": ACTIVE accounts with no visit from From to To (no
  // dates = never visited), from the same last-visit data as the Accounts
  // list's "Last visited" filter (app/components/last-visited.tsx). Account,
  // Subcontractor and Completed by (= the account's manager) still narrow it.
  // The review list takes the place of "Not visited" when both are picked.
  const notVisitedOn = filterStatus === "Not visited" && !reviewOn && !deletedOn;
  const { lastVisits: everLast, failed: everFailed } = useLastVisits({ enabled: notVisitedOn });
  const rangeOn = notVisitedOn && Boolean(dateFrom || dateTo);
  const { lastVisits: rangeLast, failed: rangeFailed } = useLastVisits({ from: dateFrom, to: dateTo, enabled: rangeOn });
  const inRange = rangeOn ? rangeLast : everLast;
  const notVisited = useMemo(() => {
    if (!notVisitedOn || !filterLists || !everLast || !inRange) return null;
    const term = search.toLowerCase().trim();
    return filterLists.accounts
      .filter((account) => account.active && !inRange[account.id])
      .filter((account) => !filterAccount || account.name === filterAccount)
      .filter((account) => !filterSub || account.subId === filterSub)
      .filter((account) => !filterManager || managerMatches(account.manager, filterManager))
      .filter((account) => !term || [account.name, account.id, account.manager, account.subName].some((value) => value.toLowerCase().includes(term)))
      .map((account) => ({ account, last: everLast[account.id] ?? "" }))
      // Oldest last visit first; never visited at the top.
      .sort((a, b) => (a.last === b.last ? a.account.name.localeCompare(b.account.name) : !a.last ? -1 : !b.last ? 1 : a.last.localeCompare(b.last)));
  }, [notVisitedOn, filterLists, everLast, inRange, search, filterAccount, filterSub, filterManager]);
  const notVisitedFailed = notVisitedOn && (everFailed || (rangeOn && rangeFailed));

  // "+ Add visit" on a "Not visited" row: the New Visit form with the account
  // picked, then back here with the same filters (in the address, ?nv=1), so
  // the account is gone from the list once its visit is saved.
  const notVisitedReturn = useMemo(() => {
    const params = new URLSearchParams({ nv: "1" });
    if (dateFrom) params.set("from", dateFrom);
    if (dateTo) params.set("to", dateTo);
    if (filterSub) params.set("sub", filterSub);
    if (filterAccount) params.set("acct", filterAccount);
    if (filterManager) params.set("mgr", filterManager);
    if (search.trim()) params.set("q", search.trim());
    return `/visits?${params.toString()}`;
  }, [dateFrom, dateTo, filterSub, filterAccount, filterManager, search]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("nv") !== "1") return;
    // The filters come back from the address once, on the way back from New Visit.
    setFilterStatus("Not visited");
    setDateFrom(params.get("from") ?? "");
    setDateTo(params.get("to") ?? "");
    setFilterSub(params.get("sub") ?? "");
    setFilterAccount(params.get("acct") ?? "");
    setFilterManager(params.get("mgr") ?? "");
    setSearch(params.get("q") ?? "");
  }, []);
  const addVisitButton = (account: VisitFilterAccount) => (
    <Link
      href={withReturnTo(`/visits/new?accountId=${encodeURIComponent(account.id)}&account=${encodeURIComponent(account.name)}`, notVisitedReturn)}
      className="ui-btn ui-nowrap"
      style={{ background: "#16a34a", color: "#ffffff", borderColor: "#16a34a" }}
      aria-label={`Add a visit to ${account.name || "this account"}`}
    >
      + Add visit
    </Link>
  );
  /** The account, or "(No name) — fix" to its Edit page when it has no name. */
  const notVisitedName = (account: VisitFilterAccount, className?: string) =>
    account.name ? (
      <AccountLink accountId={account.id} name={account.name} className={className} />
    ) : (
      <Link href={`/accounts/${encodeURIComponent(account.id)}/edit`} className={`ui-link ${className ?? ""}`.trim()}>
        (No name) — fix
      </Link>
    );

  const visitsThisMonth = useMemo(() => visits.filter((v) => toISODate(v.date).startsWith(thisMonthPrefix)).length, [visits, thisMonthPrefix]);
  const followUpsNeeded = useMemo(
    () =>
      visits.filter((v) => {
        const val = clean(v.followUpNeeded).toLowerCase();
        return val === "yes" || val === "true" || val === "needed";
      }).length,
    [visits],
  );

  const hasActiveFilters = !!(
    search || filterAccount || filterSub || filterManager || filterStatus || dateFrom || dateTo || filterSource
  );

  function clearFilters() {
    setQuick("all");
    setFilterSource("");
    setSelected(new Set());
    setSearch("");
    setFilterAccount("");
    setFilterSub("");
    setFilterManager("");
    setFilterStatus("");
    setDateFrom("");
    setDateTo("");
  }

  const filtersOn =
    [filterAccount, filterSub, filterManager, filterStatus, dateFrom, dateTo, filterSource].filter(Boolean).length + (sortBy !== "entered" ? 1 : 0);
  const visibleVisits = filteredVisits.slice(0, visibleCount);

  // Review list: tick several stops to mark them "Not a visit" together.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const shownSelected = filteredStops.filter((stop) => selected.has(stop.visitId));
  const allShownSelected = filteredStops.length > 0 && shownSelected.length === filteredStops.length;
  const toggleStop = (visitId: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(visitId)) next.delete(visitId);
      else next.add(visitId);
      return next;
    });
  const toggleAllShown = () => setSelected(allShownSelected ? new Set() : new Set(filteredStops.map((stop) => stop.visitId)));

  // "Not a visit" (gas, lunch, passing by): one stop or the ticked ones, with an optional reason.
  const [dismissIds, setDismissIds] = useState<string[] | null>(null);
  const [dismissReason, setDismissReason] = useState("");
  const [dismissIgnore, setDismissIgnore] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState("");
  const openDismiss = (ids: string[]) => {
    setDismissIds(ids);
    setDismissReason("");
    setDismissIgnore(false);
    setDismissError("");
  };
  async function confirmDismiss() {
    if (!dismissIds?.length) return;
    setDismissing(true);
    setDismissError("");
    try {
      const response = await fetch("/api/visits/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ action: "dismiss", visitIds: dismissIds, reason: dismissReason, ignoreAccount: dismissIgnore }),
      });
      const data = (await response.json()) as { success?: boolean; error?: string; deleted?: number; kept?: number; skipped?: number; ignored?: number };
      if (!response.ok || !data.success) throw new Error(data.error || "That did not work.");
      const done = (data.deleted ?? 0) + (data.kept ?? 0);
      showToast(
        `${done} vehicle stop${done === 1 ? "" : "s"} marked not a visit.${data.skipped ? ` ${data.skipped} had already been reviewed.` : ""}${data.ignored ? ` ${data.ignored} account${data.ignored === 1 ? "" : "s"} added to Ignored places.` : ""}`
      );
      setSelected((current) => {
        const next = new Set(current);
        for (const id of dismissIds) next.delete(id);
        return next;
      });
      setDismissIds(null);
      await loadStops();
    } catch (err) {
      setDismissError(err instanceof Error ? err.message : "That did not work.");
    } finally {
      setDismissing(false);
    }
  }

  // "Fill in details": the Add visit form, filled in from the stop; Save fills in this same auto visit.
  const fillInHref = (stop: VehicleStop) => {
    const params = new URLSearchParams({ review: stop.visitId, accountId: stop.accountId, account: stop.accountName, date: stop.date, manager: stop.driver });
    return withReturnTo(`/visits/new?${params.toString()}`, "/visits?source=review");
  };
  const stayedText = (stop: VehicleStop) => (stop.stillThere ? `Still there, ${formatMinutes(stop.minutes)} so far` : `Stayed ${formatMinutes(stop.minutes)}`);
  const stopButtons = (stop: VehicleStop) => (
    <div className="ui-actions-row" style={{ marginTop: 12 }}>
      <Link
        href={fillInHref(stop)}
        className="ui-btn ui-nowrap"
        style={{ background: "#16a34a", color: "#ffffff", borderColor: "#16a34a" }}
        aria-label={`Fill in details for the stop at ${stop.accountName || "this account"}`}
      >
        Fill in details
      </Link>
      <BigButton kind="second" onClick={() => openDismiss([stop.visitId])} aria-label={`${stop.accountName || "This stop"}: not a visit`}>
        Not a visit
      </BigButton>
    </div>
  );
  const stopCheckbox = (stop: VehicleStop) => (
    <label className="ui-nowrap" style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
      <input
        type="checkbox"
        checked={selected.has(stop.visitId)}
        onChange={() => toggleStop(stop.visitId)}
        style={{ width: 24, height: 24 }}
        aria-label={`Select the stop at ${stop.accountName || "this account"} on ${formatDate(stop.date) || "an unknown date"}`}
      />
      Select
    </label>
  );
  const vehicleTag = (
    <span
      className="ui-nowrap"
      title="This visit is linked to a Bouncie vehicle stop."
      style={{ display: "inline-block", marginLeft: 6, padding: "1px 8px", borderRadius: 999, fontSize: "0.8rem", background: "#e0f2fe", color: "#075985" }}
    >
      🚗 From vehicle
    </span>
  );

  // Printing puts every matching visit on paper, not only the first 50.
  function printAll() {
    setVisibleCount(filteredVisits.length || PAGE_SIZE);
    window.setTimeout(() => window.print(), 100);
  }

  const conditionPill = (visit: Visit) => (
    <StatusPill kind={conditionKind(visit.condition)}>{clean(visit.condition) ? `Condition ${clean(visit.condition)}` : "No score"}</StatusPill>
  );
  const visitHref = (visit: Visit) => `/visits/${encodeURIComponent(visit.id ?? "")}`;
  const followUpText = (visit: Visit) =>
    `${clean(visit.followUpNeeded) || "Not set"}${formatDate(visit.followUpDate) ? `, ${formatDate(visit.followUpDate)}` : ""}`;

  return (
    <Screen
      title="Visits"
      backHref="/"
      headerRight={<MoreMenu items={[{ label: LABELS.print, onSelect: printAll }]} />}
    >
      <AccountScopeBar scope={scope} what="visits" />
      {/* At the top, above the list, so it is seen without scrolling (it was
          in the bar at the bottom of the screen and was being missed). */}
      <Tips
        id="visits"
        ready={!loading}
        steps={[
          { target: '[data-tip="counts"]', text: "Tap a number to see only those visits." },
          { target: '[data-tip="add"]', text: "Tap Add visit after you check an account." },
          { target: '[data-tip="open"]', text: "Tap Open to read a visit." },
        ]}
      />
      <div className="print:hidden" data-tip="add">
        <BigButton icon="plus" href="/visits/new" className="w-full">
          Add visit
        </BigButton>
      </div>
      <div className="ui-actions-row print:hidden">
        <BigButton kind="second" onClick={() => setPlanner("today")}>
          Plan my route
        </BigButton>
        <BigButton kind="second" onClick={() => setPlanner("week")}>
          Plan my week
        </BigButton>
      </div>
      <RoutePlannerSheet mode={planner} onClose={() => setPlanner(null)} />
      {loading ? (
        <SkeletonList rows={4} />
      ) : error ? (
        <ErrorBox title="The visits did not load." text={error} />
      ) : (
        <div className="ui-print-view ui-screen-body">
          {/* Bouncie vehicle stops waiting for a person. Only when there are some. */}
          {!reviewOn && stops.length > 0 ? (
            <button
              type="button"
              className="ui-btn w-full print:hidden"
              onClick={() => {
                setFilterSource("review");
                setVisibleCount(PAGE_SIZE);
              }}
              style={{ justifyContent: "flex-start", minHeight: 64, fontSize: "1.15rem", fontWeight: 700, textAlign: "left", background: "#fef3c7", color: "#78350f", borderColor: "#f59e0b" }}
            >
              🚗 {stops.length} vehicle stop{stops.length === 1 ? " needs" : "s need"} details. Tap to review.
            </button>
          ) : null}

          {/* At a glance: tap a number to see those visits. */}
          <div className="print:hidden">
            <Counts
              data-tip="counts"
              items={[
                { label: "This month", value: visitsThisMonth, tone: "info", pressed: quick === "month", onClick: () => setQuick(quick === "month" ? "all" : "month") },
                { label: "Need follow-up", value: followUpsNeeded, tone: followUpsNeeded > 0 ? "bad" : "good", pressed: quick === "follow-up", onClick: () => setQuick(quick === "follow-up" ? "all" : "follow-up") },
                { label: "All visits", value: visits.length, tone: "off", pressed: quick === "all", onClick: () => setQuick("all") },
              ]}
            />
          </div>

          <SearchBar value={search} onChange={setSearch} label="Find a visit" placeholder="Find a visit" />

          <div className="ui-actions-row">
            <BigButton kind="second" onClick={() => setShowFilters(true)}>
              {filtersOn ? `Filter and sort (${filtersOn} on)` : "Filter and sort"}
            </BigButton>
            {hasActiveFilters ? (
              <BigButton kind="quiet" onClick={clearFilters}>
                Clear filters
              </BigButton>
            ) : null}
          </div>

          {notVisitedOn ? (
            notVisitedFailed ? (
              <ErrorBox title="The visit dates did not load." text="Refresh the page to try again." />
            ) : !notVisited ? (
              <SkeletonList rows={3} />
            ) : (
              <>
                <p className="ui-muted" role="status">
                  {notVisited.length} account{notVisited.length === 1 ? "" : "s"} not visited{dateFrom || dateTo ? " in those dates" : " (never visited)"}
                </p>
                {notVisited.length === 0 ? (
                  <EmptyState icon="search" title="Every account here was visited" text="Change the dates or the filters to see others." />
                ) : (
                  <CardList
                    label="Accounts not visited"
                    items={notVisited}
                    getKey={({ account }) => account.id}
                    renderCard={({ account, last }) => (
                      <Card title={notVisitedName(account)}>
                        <p className="ui-card-text">
                          Last visit: {last ? formatDate(last) : "Never"} · {account.manager || "No manager"}
                        </p>
                        {account.subName ? <p className="ui-card-text">Sub: {account.subName}</p> : null}
                        <div style={{ marginTop: 12 }}>{addVisitButton(account)}</div>
                      </Card>
                    )}
                    // "Not visited" has its own columns: no visit-only ones, and "Completed by" is the account's manager.
                    columns={[
                      { header: "Last visit", cell: ({ last }) => <span className="ui-nowrap">{last ? formatDate(last) : "Never"}</span> },
                      { header: "Account", cell: ({ account }) => <span className="ui-strong">{notVisitedName(account, "ui-table-rowlink")}</span> },
                      { header: "Manager", cell: ({ account }) => account.manager || "None" },
                      { header: "Subcontractor", cell: ({ account }) => account.subName || "None" },
                      { header: "Add visit", cell: ({ account }) => addVisitButton(account) },
                    ]}
                  />
                )}
              </>
            )
          ) : null}

          {reviewOn ? (
            <>
              <div className="ui-actions-row">
                <h2 className="ui-card-title" style={{ fontSize: "1.25rem" }}>
                  🚗 Vehicle stops to review
                </h2>
                <BigButton kind="quiet" onClick={() => setFilterSource("")}>
                  Back to all visits
                </BigButton>
              </div>
              <p className="ui-muted">
                Each stop is a company vehicle that stayed at an account. It does not count as a visit until someone taps Fill in details and saves.
              </p>
              {/* Who was driving: the active managers on the Staff list, each with their count. Same as Filter and sort -> Completed by. */}
              <div className="ui-chips print:hidden" role="group" aria-label="Who was driving" style={{ flexWrap: "wrap" }}>
                <button type="button" className="ui-chip" aria-pressed={!filterManager} onClick={() => setFilterManager("")}>
                  All ({stopsAnyManager.length})
                </button>
                {uniqueManagers.map((name) => (
                  <button key={name} type="button" className="ui-chip" aria-pressed={filterManager === name} onClick={() => setFilterManager(filterManager === name ? "" : name)}>
                    {name} ({stopsAnyManager.filter((stop) => managerMatches(stop.driver, name)).length})
                  </button>
                ))}
              </div>
              <p className="ui-muted" role="status">
                Showing {filteredStops.length} of {stops.length} vehicle stops to review
              </p>
              {stopsError ? <ErrorBox title="The vehicle stops did not load." text={stopsError} /> : null}
              {filteredStops.length === 0 ? (
                <EmptyState icon="search" title="No vehicle stops to review here" text="Tap All, change the filters, or tap Back to all visits." />
              ) : (
                <>
                  <div className="ui-actions-row print:hidden">
                    <BigButton kind="quiet" onClick={toggleAllShown}>
                      {allShownSelected ? "Unselect all" : `Select all ${filteredStops.length}`}
                    </BigButton>
                    {shownSelected.length > 0 ? (
                      <BigButton kind="second" onClick={() => openDismiss(shownSelected.map((stop) => stop.visitId))}>
                        Not a visit ({shownSelected.length} selected)
                      </BigButton>
                    ) : null}
                  </div>
                  <CardList
                    label="Vehicle stops to review"
                    items={filteredStops}
                    getKey={(stop) => stop.visitId}
                    renderCard={(stop) => (
                      <Card title={<AccountLink accountId={stop.accountId} name={stop.accountName || "No account name"} />} right={stopCheckbox(stop)}>
                        <p className="ui-card-text">
                          {formatDate(stop.date) || "No date"}
                          {stop.arrivedAt ? ` · Arrived ${formatTime(stop.arrivedAt)}` : ""} · {stayedText(stop)}
                        </p>
                        <p className="ui-card-text">
                          Driving: {stop.driver || "Not known"}
                          {stop.vehicle ? ` · ${stop.vehicle}` : ""}
                        </p>
                        {stopButtons(stop)}
                      </Card>
                    )}
                    columns={[
                      { header: "Select", cell: (stop) => stopCheckbox(stop) },
                      { header: "Date", cell: (stop) => <span className="ui-nowrap">{formatDate(stop.date) || "No date"}</span> },
                      {
                        header: "Account",
                        cell: (stop) => (
                          <span className="ui-strong">
                            <AccountLink accountId={stop.accountId} name={stop.accountName || "No account name"} className="ui-table-rowlink" />
                          </span>
                        ),
                      },
                      { header: "Arrived", cell: (stop) => <span className="ui-nowrap">{formatTime(stop.arrivedAt) || "Not known"}</span> },
                      { header: "How long", cell: (stop) => (stop.stillThere ? `Still there (${formatMinutes(stop.minutes)})` : formatMinutes(stop.minutes)) },
                      { header: "Driving", cell: (stop) => stop.driver || "Not known" },
                      { header: "Review", cell: (stop) => stopButtons(stop) },
                    ]}
                  />
                </>
              )}
            </>
          ) : null}

          {deletedOn ? (
            !deletedVisits || deletedVisits.length === 0 ? (
              <EmptyState icon="search" title="No deleted visits" text="Visits removed with Delete visit show here, so the owner can open and restore them." />
            ) : (
              <CardList
                label="Deleted visits"
                items={deletedVisits.filter((visit) => !search.trim() || visit.accountName.toLowerCase().includes(search.trim().toLowerCase()))}
                getKey={(visit) => visit.id}
                renderCard={(visit) => (
                  <Card title={clean(visit.accountName) || "No account name"} right={<StatusPill kind="off">Deleted</StatusPill>}>
                    <p className="ui-card-text">
                      {formatDate(visit.date) || "No date"} · {clean(visit.completedBy) || "No manager"}
                    </p>
                    <p className="ui-muted">
                      Deleted by {clean(visit.deletedBy) || "someone"} on {formatDate(visit.deletedAt.slice(0, 10))} · {clean(visit.reason) || "No reason"}
                    </p>
                    <div className="ui-actions-row" style={{ marginTop: 8 }}>
                      <BigButton kind="second" href={`/visits/${encodeURIComponent(visit.id)}`}>
                        Open to restore
                      </BigButton>
                    </div>
                  </Card>
                )}
              />
            )
          ) : null}

          {notVisitedOn || reviewOn || deletedOn ? null : (
          <p className="ui-muted" role="status">
            Showing {filteredVisits.length} of {visits.length} visits
          </p>
          )}

          {notVisitedOn || reviewOn || deletedOn ? null : filteredVisits.length === 0 ? (
            <EmptyState icon="search" title="No visits here" text="Tap All visits to see every visit, or Add visit to log one." />
          ) : (
            <>
              <CardList
                label="Visits"
                items={visibleVisits.map((visit, index) => ({ visit, index }))}
                getKey={({ visit, index }) => `${visit.id || "visit"}-${index}`}
                renderCard={({ visit }) => (
                  <Card title={<AccountLink accountId={clean(visit.accountId)} name={clean(visit.accountName) || "No account name"} />} right={conditionPill(visit)}>
                    <p className="ui-card-text">
                      {formatDate(visit.date) || "No date"} · {clean(visit.visitType) || "No type"} · {clean(visit.manager) || "No manager"}
                      {visit.fromVehicle ? vehicleTag : null}
                    </p>
                    {clean(visit.subcontractor) ? <p className="ui-card-text">Sub: {clean(visit.subcontractor)}</p> : null}
                    <p className="ui-card-text">Follow-up: {followUpText(visit)}</p>
                    {clean(visit.notes) ? <p className="ui-card-text ui-clamp">{clean(visit.notes)}</p> : null}
                    {visit.id ? (
                      <div style={{ marginTop: 12 }}>
                        <BigButton href={visitHref(visit)} data-tip="open" aria-label={`Open the visit to ${clean(visit.accountName) || "this account"} on ${formatDate(visit.date) || "an unknown date"}`}>
                          {LABELS.open}
                        </BigButton>
                      </div>
                    ) : null}
                  </Card>
                )}
                columns={[
                  {
                    header: "Date",
                    cell: ({ visit }) =>
                      visit.id ? (
                        <Link href={visitHref(visit)} className="ui-table-rowlink ui-nowrap">
                          {formatDate(visit.date) || "No date"}
                        </Link>
                      ) : (
                        <span className="ui-nowrap">{formatDate(visit.date) || "No date"}</span>
                      ),
                  },
                  {
                    header: "Account",
                    cell: ({ visit }) => (
                      <span className="ui-strong">
                        <AccountLink accountId={clean(visit.accountId)} name={clean(visit.accountName) || "No account name"} className="ui-table-rowlink" />
                      </span>
                    ),
                  },
                  {
                    header: "Visit Type",
                    cell: ({ visit }) => (
                      <>
                        {clean(visit.visitType) || "None"}
                        {visit.fromVehicle ? vehicleTag : null}
                      </>
                    ),
                  },
                  { header: "Completed By", cell: ({ visit }) => clean(visit.manager) || "None" },
                  { header: "Subcontractor", cell: ({ visit }) => clean(visit.subcontractor) || "None" },
                  { header: "Condition", cell: ({ visit }) => conditionPill(visit) },
                  { header: "Follow-Up", cell: ({ visit }) => clean(visit.followUpNeeded) || "Not set" },
                  { header: "Follow-Up Date", cell: ({ visit }) => <span className="ui-nowrap">{formatDate(visit.followUpDate) || "None"}</span> },
                  { header: "Notes", cell: ({ visit }) => <span className="ui-clamp">{clean(visit.notes) || "None"}</span> },
                ]}
              />

              {visibleCount < filteredVisits.length ? (
                <div>
                  <BigButton kind="second" onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}>
                    Show {Math.min(PAGE_SIZE, filteredVisits.length - visibleCount)} more
                  </BigButton>
                </div>
              ) : null}
            </>
          )}
        </div>
      )}

      <Sheet open={showFilters} title="Filter and sort" onClose={() => setShowFilters(false)} closeLabel="Done">
        <SelectField label="Account" value={filterAccount} onChange={(e) => setFilterAccount(e.target.value)}>
          <option value="">All Accounts</option>
          {uniqueAccounts.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </SelectField>
        <SelectField label="Subcontractor" value={filterSub} onChange={(e) => setFilterSub(e.target.value)}>
          <option value="">{filterLists ? "All Subs" : "Loading subs…"}</option>
          {activeSubs.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          {inactiveSubs.length > 0 ? (
            <optgroup label="Inactive">
              {inactiveSubs.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </SelectField>
        <SelectField label="Completed by" value={filterManager} onChange={(e) => setFilterManager(e.target.value)}>
          <option value="">All Managers</option>
          {uniqueManagers.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </SelectField>
        <SelectField label="Status" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
          <option value="">All Statuses</option>
          <option value="Visited">Visited</option>
          <option value="Scheduled">Scheduled</option>
          <option value="Missed">Missed</option>
          <option value="Not visited">Not visited (active accounts)</option>
        </SelectField>
        <SelectField
          label="Source"
          value={filterSource}
          onChange={(e) => {
            setFilterSource(e.target.value as SourceFilter);
            setVisibleCount(PAGE_SIZE);
          }}
        >
          <option value="">All visits</option>
          <option value="vehicle">From vehicle 🚗</option>
          <option value="review">Vehicle stops to review{stops.length ? ` (${stops.length})` : ""}</option>
          {deletedVisits ? <option value="deleted">Deleted visits ({deletedVisits.length})</option> : null}
        </SelectField>
        <Field label="From date" optional type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
        <Field label="To date" optional type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
        <SelectField label="Sort" value={sortBy} onChange={(e) => setSortBy(e.target.value as VisitSort)}>
          <option value="entered">Newest entered first</option>
          <option value="date">Visit date (newest)</option>
          <option value="account">Account A–Z</option>
        </SelectField>
        <p className="ui-muted" role="status">
          {deletedOn
            ? `${deletedVisits?.length ?? 0} deleted visit${deletedVisits?.length === 1 ? "" : "s"}`
            : reviewOn
            ? `${filteredStops.length} vehicle stop${filteredStops.length === 1 ? "" : "s"} to review`
            : notVisitedOn
            ? notVisited
              ? `${notVisited.length} account${notVisited.length === 1 ? "" : "s"} not visited`
              : "Loading…"
            : `${filteredVisits.length} visit${filteredVisits.length === 1 ? "" : "s"}`}
        </p>
        <div>
          <BigButton kind="quiet" onClick={clearFilters}>
            Clear filters
          </BigButton>
        </div>
      </Sheet>

      <Sheet
        open={dismissIds !== null}
        title={dismissIds && dismissIds.length > 1 ? `${dismissIds.length} stops: not a visit?` : "Not a visit?"}
        text="Gas, lunch, passing by. The stop comes off this list and never counts as a visit. If its auto visit has notes, the visit is kept (not counted); with no notes, it is removed."
        onClose={() => setDismissIds(null)}
        busy={dismissing}
        actions={
          <BigButton busy={dismissing} busyLabel="Saving…" onClick={() => void confirmDismiss()}>
            {dismissIds && dismissIds.length > 1 ? `Mark ${dismissIds.length} not a visit` : "Mark not a visit"}
          </BigButton>
        }
      >
        <div className="ui-chips" role="group" aria-label="Quick reason" style={{ flexWrap: "wrap" }}>
          {["Gas", "Lunch", "Passing by"].map((reason) => (
            <button key={reason} type="button" className="ui-chip" aria-pressed={dismissReason === reason} onClick={() => setDismissReason(dismissReason === reason ? "" : reason)}>
              {reason}
            </button>
          ))}
        </div>
        <Field label="Reason" optional value={dismissReason} onChange={(e) => setDismissReason(e.target.value)} placeholder="Gas, lunch, passing by…" />
        {/* Ignored places (Settings -> Bouncie): stops at this account are never picked up again. */}
        <label className="ui-toggle" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={dismissIgnore} onChange={(e) => setDismissIgnore(e.target.checked)} />
          <span>{dismissIds && dismissIds.length > 1 ? "Never pick up stops at these accounts again." : "Never pick up stops at this account again."}</span>
        </label>
        {dismissError ? <ErrorBox title="That did not work." text={dismissError} /> : null}
      </Sheet>
    </Screen>
  );
}
