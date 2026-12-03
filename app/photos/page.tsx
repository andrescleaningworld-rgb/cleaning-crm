"use client";

// Photos: every photo in the app in one place, by account, issue and date.
// Staff only (proxy.ts default gate, and the API checks the staff session).
// Behind FEATURE_PHOTOS. The page reads the photo index
// (/api/photo-index); the files stay where they are.
//
// First view: one card per account (its newest photo as the thumbnail, how
// many photos, when the last one was taken), newest first. No photos load
// until an account is tapped. Then: that account's photos, newest first.
// Before / After photos of the same day sit side by side. Tap a photo for
// full screen: swipe left / right, who and when, and a button to the item it
// belongs to. Small thumbnails; more load as you scroll.

import { LOCATION_FILTER, siteBadge } from "@/lib/photoLocation";
import { isVideoUrl } from "@/lib/crewPhotos";
import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import AddPhotos from "./add-photos";
import ImportPhotos from "./import-photos";
import { MAX_SHARE, tooManyText, usePhotoShare } from "./share-photos";
import AccountLink from "../components/AccountLink";
import { AccountScopeBar, useAccountScope } from "../components/account-scope";
import { AddButton, BigButton, Icon, Counts, EmptyState, ErrorBox, Field, PullToRefresh, Screen, SearchBar, Sheet, SkeletonList, Tips, showToast } from "@/app/ui";

type Photo = {
  id: number;
  store: "blob" | "drive";
  url: string;
  accountId: string;
  accountName: string;
  kind: string;
  moment: "" | "before" | "after";
  linkedLabel: string;
  linkedHref: string;
  takenBy: string;
  takenAt: string;
  isImage: boolean;
  viaApp?: boolean;
  /** The "Show on TV" star. */
  showOnTv?: boolean;
  /** Small copy saved with the photo (site survey shots); "" = none. */
  thumbUrl?: string;
  /** The shot's label ("Alarm panel"). */
  caption?: string;
  /** Crew photos: their tag, and hidden from the customer portal. */
  tag?: string;
  hiddenFromCustomer?: boolean;
  /** CW Now photos: taken on site? (lib/photoLocation.ts siteBadge). Staff only. */
  siteCheck?: string;
  siteDistanceM?: number | null;
  /** Before the stamp; "" = url is the original. */
  originalUrl?: string;
};

type ApiAnswer = {
  success?: boolean;
  on?: boolean;
  photos?: Photo[];
  more?: boolean;
  counts?: { total: number; week: number; problems: number; beforeAfter: number } | null;
  accounts?: { name: string; count: number }[] | null;
  /** view=accounts: one card per account. */
  cards?: Card[];
};

type Cover = { store: "blob" | "drive"; url: string; thumbUrl: string; viaApp: boolean };
type Card = { name: string; accountId: string; count: number; lastAt: string; cover: Cover | null };

/** The Account filter for photos saved with no account (lib/pg/photo-index.ts NO_ACCOUNT). */
const NO_ACCOUNT = "__none__";
const accountTitle = (name: string) => (name === NO_ACCOUNT || !name ? "No account" : name);

const KINDS = ["Complaint", "Crew problem", "Sub photo", "Extra job", "Estimate", "Equipment", "Visit", "Site survey", "Crew"];
type DateChoice = "all" | "today" | "week" | "month" | "pick";
const DATE_LABEL: Record<DateChoice, string> = { all: "Date", today: "Today", week: "This week", month: "This month", pick: "Dates" };

/* ---------- pictures ---------- */

function driveId(url: string): string {
  return url.match(/\/d\/([^/?]+)/)?.[1] ?? url.match(/[?&]id=([^&]+)/)?.[1] ?? "";
}

/** A small version for the grid: Next's image resizer for Blob files, Drive's own thumbnail for Drive files. */
function thumbUrl(photo: Pick<Photo, "store" | "url" | "thumbUrl" | "viaApp">): string {
  // Saved with its own small copy (site survey shots): no resizing needed.
  if (photo.thumbUrl) return photo.thumbUrl;
  if (photo.store === "drive") {
    const id = driveId(photo.url);
    // Added from Drive by hand: the file may be shared only with the app, so the app fetches its picture.
    if (photo.viaApp && id) return `/api/photo-index/drive?file=${encodeURIComponent(id)}&s=400`;
    return id ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w400` : photo.url;
  }
  return `/_next/image?url=${encodeURIComponent(photo.url)}&w=384&q=75`;
}

function fullUrl(photo: Photo): string {
  if (photo.store === "drive") {
    const id = driveId(photo.url);
    if (photo.viaApp && id) return `/api/photo-index/drive?file=${encodeURIComponent(id)}&s=1600`;
    return id ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w1600` : photo.url;
  }
  return `/_next/image?url=${encodeURIComponent(photo.url)}&w=1200&q=75`;
}

const dayKey = (iso: string) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const label = (photo: Photo) =>
  `${photo.moment === "before" ? "Before" : photo.moment === "after" ? "After" : photo.tag === "problem" ? "Problem" : photo.caption || photo.kind} · ${shortDate(photo.takenAt)}${photo.hiddenFromCustomer ? " · hidden" : ""}`;

function isoDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dateRange(choice: DateChoice, from: string, to: string): { from: string; to: string } {
  const now = new Date();
  if (choice === "today") return { from: isoDay(now), to: isoDay(now) };
  if (choice === "week") {
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    return { from: isoDay(monday), to: isoDay(now) };
  }
  if (choice === "month") return { from: isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), to: isoDay(now) };
  if (choice === "pick") return { from, to };
  return { from: "", to: "" };
}

/** A short video from the crew (CW Now Send photos): saved with is_image false and a video address. */
const isVideo = (photo: Pick<Photo, "isImage" | "url">) => !photo.isImage && isVideoUrl(photo.url);

/** The ▶ over a video's tile. */
function PlayMark() {
  return (
    <span
      aria-hidden="true"
      style={{
        position: "absolute",
        top: "50%",
        left: "50%",
        transform: "translate(-50%, -50%)",
        width: 52,
        height: 52,
        borderRadius: 999,
        background: "rgba(0,0,0,0.6)",
        color: "#fff",
        fontSize: 24,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        paddingLeft: 4,
      }}
    >
      ▶
    </span>
  );
}

/** A tile. In Select mode (checked is true / false) a tap ticks it instead of opening it. */
function Thumb({ photo, onOpen, checked }: { photo: Photo; onOpen: () => void; checked?: boolean }) {
  const selecting = checked !== undefined;
  const name = `${isVideo(photo) ? "Video. " : ""}${label(photo)}${photo.accountName ? `, ${photo.accountName}` : ""}`;
  return (
    <button
      type="button"
      className={`ph-thumb${checked ? " ph-thumb-checked" : ""}`}
      onClick={onOpen}
      aria-pressed={selecting ? checked : undefined}
      aria-label={selecting ? `${name}. ${checked ? "Picked. Tap to unpick." : "Tap to pick."}` : `${name}. Open full screen.`}
    >
      {isVideo(photo) ? (
        <>
          {photo.thumbUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo.thumbUrl} alt="" loading="lazy" decoding="async" />
          ) : (
            <span className="ph-file" style={{ background: "#1e293b" }} />
          )}
          <PlayMark />
        </>
      ) : photo.isImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumbUrl(photo)} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="ph-file">PDF</span>
      )}
      <SiteBadge photo={photo} />
      <span className="ph-label">{label(photo)}</span>
      {selecting ? (
        <span className="ph-check" aria-hidden="true">
          {checked ? "✓" : ""}
        </span>
      ) : null}
    </button>
  );
}

/** ✅ On site / ⚠️ 0.4 mi from site / ❓ No location, on CW Now photos (staff only). */
function SiteBadge({ photo, inline = false }: { photo: Photo; inline?: boolean }) {
  const badge = siteBadge(photo.siteCheck ?? "", photo.siteDistanceM);
  if (!badge) return null;
  const colors = badge.tone === "good" ? { background: "#dcfce7", color: "#14532d" } : badge.tone === "warn" ? { background: "#fef3c7", color: "#78350f" } : { background: "#e2e8f0", color: "#1e293b" };
  return (
    <span
      title={badge.text}
      style={{
        ...colors,
        ...(inline ? { display: "inline-block" } : { position: "absolute", top: 6, left: 6 }),
        borderRadius: 999,
        padding: "2px 8px",
        fontSize: 12,
        fontWeight: 800,
        lineHeight: 1.4,
      }}
    >
      {badge.icon} {badge.text}
    </span>
  );
}

/** One account on the first view: tap it to see its photos. */
function AccountCard({ card, onOpen }: { card: Card; onOpen: () => void }) {
  const title = accountTitle(card.name);
  return (
    <button type="button" className="ph-account" onClick={onOpen} aria-label={`${title}: ${card.count} photo${card.count === 1 ? "" : "s"}. Open.`}>
      <span className="ph-account-thumb">
        {card.cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumbUrl(card.cover)} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="ph-file">PDF</span>
        )}
      </span>
      <span className="ph-account-text">
        <span className="ph-account-name">{title}</span>
        <span className="ui-muted">
          {card.count} photo{card.count === 1 ? "" : "s"} · last {shortDate(card.lastAt)}
        </span>
      </span>
    </button>
  );
}

/* ---------- full screen ---------- */

function Viewer({
  photos,
  index,
  onIndex,
  onClose,
  onStar,
  onHide,
  onShare,
  sharing,
}: {
  photos: Photo[];
  index: number;
  onIndex: (next: number) => void;
  onClose: () => void;
  onStar: (photo: Photo, on: boolean) => Promise<void>;
  onHide: (photo: Photo, hidden: boolean) => Promise<void>;
  /** Share just this photo (share-photos.tsx). */
  onShare: (photo: Photo) => void;
  sharing: boolean;
}) {
  const photo = photos[index];
  const [starring, setStarring] = useState(false);
  const [hiding, setHiding] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const go = useCallback((delta: number) => onIndex(Math.min(photos.length - 1, Math.max(0, index + delta))), [index, photos.length, onIndex]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft") go(-1);
      if (event.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", onKey);
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = before;
    };
  }, [go, onClose]);

  if (!photo) return null;
  return (
    <div
      className="ph-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={`Photo ${index + 1} of ${photos.length}`}
      onTouchStart={(event) => {
        touch.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
      }}
      onTouchEnd={(event) => {
        const start = touch.current;
        touch.current = null;
        if (!start) return;
        const dx = event.changedTouches[0].clientX - start.x;
        const dy = event.changedTouches[0].clientY - start.y;
        // A sideways swipe: left = next, right = the one before.
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
      }}
    >
      <div className="ph-viewer-top">
        <span>
          {index + 1} / {photos.length}
        </span>
        <button type="button" className="ph-viewer-btn" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="ph-viewer-stage">
        {index > 0 ? (
          <button type="button" className="ph-viewer-btn ph-viewer-prev" onClick={() => go(-1)} aria-label="Photo before">
            ‹
          </button>
        ) : null}
        {isVideo(photo) ? (
          <video key={photo.id} src={photo.url} poster={photo.thumbUrl || undefined} controls playsInline preload="metadata" style={{ maxWidth: "100%", maxHeight: "100%" }} />
        ) : photo.isImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={photo.id} src={fullUrl(photo)} alt={`${label(photo)}${photo.accountName ? `, ${photo.accountName}` : ""}`} />
        ) : (
          <a className="ui-btn ui-btn-main" href={photo.url} target="_blank" rel="noopener noreferrer">
            Open the PDF
          </a>
        )}
        {index < photos.length - 1 ? (
          <button type="button" className="ph-viewer-btn ph-viewer-next" onClick={() => go(1)} aria-label="Next photo">
            ›
          </button>
        ) : null}
      </div>
      <div className="ph-viewer-info">
        <p className="ph-viewer-account">{photo.accountName ? <AccountLink accountId={photo.accountId} name={photo.accountName} /> : "No account"}</p>
        <p>
          {photo.moment === "before" ? "Before · " : photo.moment === "after" ? "After · " : ""}
          {photo.kind}
        </p>
        <p>
          {photo.takenBy ? `${photo.takenBy} · ` : ""}
          {longDate(photo.takenAt)}
        </p>
        {siteBadge(photo.siteCheck ?? "", photo.siteDistanceM) ? (
          <p>
            <SiteBadge photo={photo} inline />
          </p>
        ) : null}
        <div className="ph-viewer-actions">
          {photo.linkedHref ? (
            <Link href={photo.linkedHref} className="ui-btn ui-btn-main" onClick={onClose}>
              {photo.linkedLabel || "Open"}
            </Link>
          ) : null}
          {/* The star: starred photos are the slideshow on the office TV. Pictures in the app's own storage only. */}
          {photo.isImage && photo.store === "blob" ? (
            <button
              type="button"
              className={photo.showOnTv ? "ui-btn ui-btn-main" : "ui-btn ui-btn-second"}
              aria-pressed={photo.showOnTv === true}
              disabled={starring}
              onClick={() => {
                setStarring(true);
                void onStar(photo, !photo.showOnTv).finally(() => setStarring(false));
              }}
            >
              {photo.showOnTv ? "★ On the TV" : "☆ Show on TV"}
            </button>
          ) : null}
          {/* Crew photos show in the customer portal unless hidden here (a Problem photo starts hidden). */}
          {photo.kind === "Crew" ? (
            <button
              type="button"
              className={photo.hiddenFromCustomer ? "ui-btn ui-btn-main" : "ui-btn ui-btn-second"}
              aria-pressed={photo.hiddenFromCustomer === true}
              disabled={hiding}
              onClick={() => {
                setHiding(true);
                void onHide(photo, !photo.hiddenFromCustomer).finally(() => setHiding(false));
              }}
            >
              {photo.hiddenFromCustomer ? "🚫 Hidden from customer · Show it" : "👁 Customer sees it · Hide"}
            </button>
          ) : null}
          <button type="button" className="ui-btn ui-btn-second ph-viewer-original" disabled={sharing} aria-busy={sharing || undefined} onClick={() => onShare(photo)}>
            {sharing ? <span className="ui-spinner" aria-hidden="true" /> : <Icon name="share" />}
            <span>{sharing ? "Getting the photo…" : "Share"}</span>
          </button>
          <a className="ui-btn ui-btn-second ph-viewer-original" href={photo.url} target="_blank" rel="noopener noreferrer">
            {photo.originalUrl ? "Stamped photo" : isVideo(photo) ? "Open the video" : "Original file"}
          </a>
          {/* CW Now photos keep the phone's file too, before the time stamp. */}
          {photo.originalUrl ? (
            <a className="ui-btn ui-btn-second ph-viewer-original" href={photo.originalUrl} target="_blank" rel="noopener noreferrer">
              Original (no stamp)
            </a>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* ---------- the page ---------- */

function PhotosContent() {
  const params = useSearchParams();
  const [state, setState] = useState<"loading" | "off" | "ready" | "failed">("loading");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [counts, setCounts] = useState({ total: 0, week: 0, problems: 0, beforeAfter: 0 });
  const [accounts, setAccounts] = useState<{ name: string; count: number }[]>([]);
  const [cards, setCards] = useState<Card[]>([]);

  // The "Show on TV" star: starred photos are the slideshow on the office TV.
  const starPhoto = useCallback(async (photo: Photo, on: boolean) => {
    try {
      const response = await fetch("/api/photo-index/star", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: photo.id, on }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!response.ok || data.success !== true) throw new Error(data.error || "That did not save. Try again.");
      setPhotos((current) => current.map((item) => (item.id === photo.id ? { ...item, showOnTv: on } : item)));
      showToast(on ? "It will show on the TV." : "Taken off the TV.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "That did not save. Try again.", "bad");
    }
  }, []);

  // A crew photo hidden from the customer portal, or shown again.
  const hidePhoto = useCallback(async (photo: Photo, hidden: boolean) => {
    try {
      const response = await fetch("/api/photo-index/hide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: photo.id, hidden }) });
      const data = (await response.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (!response.ok || data.success !== true) throw new Error(data.error || "That did not save. Try again.");
      setPhotos((current) => current.map((item) => (item.id === photo.id ? { ...item, hiddenFromCustomer: hidden } : item)));
      showToast(hidden ? "Hidden from the customer." : "The customer sees it now.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "That did not save. Try again.", "bad");
    }
  }, []);

  const [search, setSearch] = useState("");
  const [typed, setTyped] = useState("");
  const [account, setAccount] = useState(params.get("account") ?? "");
  const accountId = params.get("accountId") ?? "";
  // Opened from an account's page: a way back, for as long as that account is still the one showing.
  const scope = useAccountScope();
  const [kind, setKind] = useState("");
  const [group, setGroup] = useState<"" | "problems" | "before-after" | typeof LOCATION_FILTER>("");
  const [dateChoice, setDateChoice] = useState<DateChoice>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [picker, setPicker] = useState<"account" | "kind" | "date" | null>(null);
  const [viewer, setViewer] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  // Select mode: tap tiles to pick which ones to share.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const { share, sheet: shareSheet, busy: shareBusy } = usePhotoShare(kind);
  const sentinel = useRef<HTMLDivElement>(null);

  // The search box waits a moment after the last key.
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [typed]);

  const range = dateRange(dateChoice, from, to);
  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (search) q.set("q", search);
    if (account) q.set("account", account);
    if (accountId && account === (params.get("account") ?? "")) q.set("accountId", accountId);
    if (kind) q.set("kind", kind);
    if (group) q.set("group", group);
    const startOf = (day: string) => new Date(`${day}T00:00:00`);
    if (range.from && !Number.isNaN(startOf(range.from).getTime())) q.set("from", startOf(range.from).toISOString());
    if (range.to && !Number.isNaN(startOf(range.to).getTime())) {
      const end = startOf(range.to);
      end.setDate(end.getDate() + 1);
      q.set("to", end.toISOString());
    }
    // "This week" on the counts starts on the viewer's Monday.
    const now = new Date();
    q.set("weekStart", new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7)).toISOString());
    return q.toString();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, account, accountId, kind, group, range.from, range.to]);

  const load = useCallback(
    async (cursor?: Photo) => {
      const q = new URLSearchParams(query);
      // No account picked: the account cards only, no photos.
      if (!account) q.set("view", "accounts");
      if (cursor) {
        q.set("beforeAt", cursor.takenAt);
        q.set("beforeId", String(cursor.id));
      }
      const response = await fetch(`/api/photo-index?${q.toString()}`, { cache: "no-store" });
      const data = (await response.json().catch(() => ({}))) as ApiAnswer;
      if (!response.ok || data.success === false) throw new Error("failed");
      return data;
    },
    [query, account]
  );

  const refresh = useCallback(async () => {
    try {
      const data = await load();
      if (!data.on) {
        setState("off");
        return;
      }
      setPhotos(data.photos ?? []);
      setMore(data.more === true);
      // Kept while one account is open, so its name still links to its account page.
      if (data.cards) setCards(data.cards);
      if (data.counts) setCounts(data.counts);
      if (data.accounts) setAccounts(data.accounts);
      setState("ready");
    } catch {
      setState("failed");
    }
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Other photos showing (another account, other filters): Select mode starts over.
  useEffect(() => {
    setSelecting(false);
    setSelected(new Set());
  }, [query, account]);

  const pickedPhotos = useMemo(() => photos.filter((photo) => selected.has(photo.id)), [photos, selected]);
  function togglePick(photo: Photo) {
    if (!selected.has(photo.id) && selected.size >= MAX_SHARE) {
      showToast(tooManyText(selected.size + 1), "bad");
      return;
    }
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(photo.id)) next.delete(photo.id);
      else next.add(photo.id);
      return next;
    });
  }
  /** A tile was tapped: ticked in Select mode, full screen otherwise. */
  const tap = (photo: Photo, index: number) => (selecting ? togglePick(photo) : setViewer(index));
  const canShare = state === "ready" && Boolean(account) && photos.length > 0;
  function shareShowing() {
    if (selecting) {
      if (pickedPhotos.length === 0) {
        showToast("Tap the photos you want first.", "bad");
        return;
      }
      void share(pickedPhotos);
    } else void share(photos, more);
  }

  const loadMore = useCallback(async () => {
    if (!account || loadingMore || !more || photos.length === 0) return;
    setLoadingMore(true);
    try {
      const data = await load(photos[photos.length - 1]);
      setPhotos((current) => [...current, ...(data.photos ?? [])]);
      setMore(data.more === true);
    } catch {
      showToast("More photos did not load. Scroll again to retry.", "bad");
    } finally {
      setLoadingMore(false);
    }
  }, [account, load, loadingMore, more, photos]);

  // More load as you scroll: when the marker under the list comes into view.
  useEffect(() => {
    const marker = sentinel.current;
    if (!marker || !more) return;
    const observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && void loadMore(), { rootMargin: "600px" });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [loadMore, more]);

  // Grouped by account, in the order they first appear (newest first).
  const groups = useMemo(() => {
    const byAccount = new Map<string, { name: string; items: { photo: Photo; index: number }[] }>();
    photos.forEach((photo, index) => {
      const name = photo.accountName || (photo.kind === "Equipment" ? "Equipment" : "No account");
      if (!byAccount.has(name)) byAccount.set(name, { name, items: [] });
      byAccount.get(name)?.items.push({ photo, index });
    });
    return [...byAccount.values()].map((entry) => {
      // Before / After of the same day, side by side.
      const days = new Map<string, { before: { photo: Photo; index: number }[]; after: { photo: Photo; index: number }[] }>();
      for (const item of entry.items) {
        if (!item.photo.moment) continue;
        const key = dayKey(item.photo.takenAt);
        if (!days.has(key)) days.set(key, { before: [], after: [] });
        days.get(key)?.[item.photo.moment].push(item);
      }
      const pairs: { day: string; before: { photo: Photo; index: number }; after: { photo: Photo; index: number } }[] = [];
      const paired = new Set<number>();
      for (const [day, sides] of days) {
        const count = Math.min(sides.before.length, sides.after.length);
        for (let i = 0; i < count; i++) {
          pairs.push({ day, before: sides.before[i], after: sides.after[i] });
          paired.add(sides.before[i].photo.id);
          paired.add(sides.after[i].photo.id);
        }
      }
      const first = entry.items[0]?.photo;
      return { name: entry.name, accountId: first?.accountName ? first.accountId : "", isAccount: Boolean(first?.accountName), total: entry.items.length, pairs, rest: entry.items.filter((item) => !paired.has(item.photo.id)) };
    });
  }, [photos]);

  // A card was tapped: that account's photos, with a step in the history so Back comes back to the cards.
  function openAccount(card: Card) {
    const name = card.name || NO_ACCOUNT;
    try {
      window.history.pushState(null, "", `/photos?account=${encodeURIComponent(name)}`);
    } catch {
      // No history: it still opens.
    }
    setViewer(null);
    setAccount(name);
    window.scrollTo({ top: 0 });
  }
  function showAllAccounts() {
    try {
      window.history.pushState(null, "", "/photos");
    } catch {
      // No history: it still goes back to the cards.
    }
    setViewer(null);
    setAccount("");
  }
  // The phone's Back button: the account in the address again (none = the cards).
  useEffect(() => {
    const onPop = () => setAccount(new URLSearchParams(window.location.search).get("account") ?? "");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const filtersOn = Boolean(search || account || kind || group || dateChoice !== "all");
  function clearFilters() {
    setTyped("");
    setSearch("");
    setAccount("");
    setKind("");
    setGroup("");
    setDateChoice("all");
    setFrom("");
    setTo("");
  }

  return (
    <Screen
      title="Photos"
      subtitle="Every photo in the app, by account, issue and date."
      backHref="/"
      addAction={
        state === "ready" ? (
          <>
            {/* Shares what is showing after the filters, or the ones picked in Select mode. */}
            {canShare ? (
              <BigButton kind="second" icon="share" busy={shareBusy && viewer === null} busyLabel="Getting the photos…" onClick={shareShowing}>
                {selecting ? (pickedPhotos.length > 0 ? `Share ${pickedPhotos.length} selected` : "Share selected") : `Share ${photos.length}${more ? "+" : ""} photo${photos.length === 1 && !more ? "" : "s"}`}
              </BigButton>
            ) : null}
            <AddButton onClick={() => setAdding(true)}>Add photos</AddButton>
          </>
        ) : undefined
      }
    >
      {account && account === (params.get("account") ?? "") ? <AccountScopeBar scope={scope} what="photos" /> : null}
      {/* One account's Photos (from its page): bring in old crew photos for the customer portal. */}
      {state === "ready" && accountId && account === (params.get("account") ?? "") ? <ImportPhotos accountId={accountId} accountName={account} onImported={() => void refresh()} /> : null}
      <AddPhotos open={adding} onClose={() => setAdding(false)} onAdded={() => void refresh()} startAccount={account} />
      <Tips
        id="photos"
        ready={state === "ready"}
        steps={[
          { target: '[data-tip="counts"]', text: "Every photo in the app is here. Tap a number to see only those." },
          { target: '[data-tip="chips"]', text: "Narrow it down by account, by issue or by date." },
          { target: ".ph-account", text: "Tap an account to see its photos." },
          { target: ".ph-thumb", text: "Tap a photo to see it full screen. Swipe left or right for the next one." },
          { target: ".ui-page-add .ui-btn-main", text: "Have photos on your phone or in Google Drive? Tap Add photos to put them here." },
        ]}
      />
      <PullToRefresh
        onRefresh={async () => {
          await refresh();
          showToast("Updated ✓");
        }}
      />

      {state === "loading" ? (
        <SkeletonList rows={3} />
      ) : state === "off" ? (
        <EmptyState title="Photos is not turned on here yet" text="It works once FEATURE_PHOTOS is on and this database has the photo index." />
      ) : state === "failed" ? (
        <ErrorBox title="The photos did not load." onRetry={() => void refresh()} />
      ) : (
        <>
          <SearchBar value={typed} onChange={setTyped} label="Find an account" placeholder="Find an account" />

          <Counts
            data-tip="counts"
            items={[
              { label: "This week", value: counts.week, tone: "info", pressed: dateChoice === "week" && !group, onClick: () => (dateChoice === "week" && !group ? setDateChoice("all") : (setGroup(""), setDateChoice("week"))) },
              { label: "Problems", value: counts.problems, tone: counts.problems > 0 ? "bad" : "good", pressed: group === "problems", onClick: () => setGroup(group === "problems" ? "" : "problems") },
              { label: "Before / After", value: counts.beforeAfter, tone: "good", pressed: group === "before-after", onClick: () => setGroup(group === "before-after" ? "" : "before-after") },
            ]}
          />

          <div className="ui-chips" role="group" aria-label="Filters" data-tip="chips">
            <button type="button" className="ui-chip" aria-pressed={account !== ""} onClick={() => setPicker("account")}>
              {account ? `Account: ${accountTitle(account)}` : "Account"}
            </button>
            <button type="button" className="ui-chip" aria-pressed={kind !== ""} onClick={() => setPicker("kind")}>
              {kind ? `Issue: ${kind}` : "Issue"}
            </button>
            <button type="button" className="ui-chip" aria-pressed={dateChoice !== "all"} onClick={() => setPicker("date")}>
              {dateChoice === "pick" && (from || to) ? `${from || "…"} to ${to || "…"}` : DATE_LABEL[dateChoice]}
            </button>
            {/* CW Now photos not taken on site (⚠️) or with no location (❓). */}
            <button type="button" className="ui-chip" aria-pressed={group === LOCATION_FILTER} onClick={() => setGroup(group === LOCATION_FILTER ? "" : LOCATION_FILTER)}>
              ⚠️ ❓ Not on site / no location
            </button>
          </div>

          {account ? (
            <div className="ph-account-head">
              <BigButton kind="second" onClick={showAllAccounts}>
                ← All accounts
              </BigButton>
              <h2 className="ui-section-title">{account === NO_ACCOUNT ? "No account" : <AccountLink accountId={accountId || cards.find((card) => card.name === account)?.accountId || ""} name={account} />}</h2>
            </div>
          ) : null}

          <p className="ui-muted" role="status">
            {!account
              ? `${cards.length} account${cards.length === 1 ? "" : "s"} with photos · ${counts.total} photos in all`
              : photos.length === 0
                ? "No photos"
                : `Showing ${photos.length}${more ? "+" : ""} photos`}
            {canShare ? " · " : ""}
            {canShare ? (
              <button
                type="button"
                className="ui-link ph-clear"
                aria-pressed={selecting}
                onClick={() => {
                  setSelecting(!selecting);
                  setSelected(new Set());
                }}
              >
                {selecting ? "Cancel" : "Select"}
              </button>
            ) : null}
            {filtersOn ? " · " : ""}
            {filtersOn ? (
              <button type="button" className="ui-link ph-clear" onClick={clearFilters}>
                Clear filters
              </button>
            ) : null}
          </p>

          {!account ? (
            cards.length === 0 ? (
              <EmptyState
                title={filtersOn ? "No accounts match" : "No photos yet"}
                text={filtersOn ? "Tap Clear filters to see every account." : "Photos show up here as soon as someone adds one: on a complaint, a crew problem, an extra job, or from the sub portal. Have some already? Tap Add photos."}
                action={
                  filtersOn ? (
                    <BigButton kind="second" onClick={clearFilters}>
                      Clear filters
                    </BigButton>
                  ) : undefined
                }
              />
            ) : (
              <div className="ph-accounts">
                {cards.map((card) => (
                  <AccountCard key={card.name || NO_ACCOUNT} card={card} onOpen={() => openAccount(card)} />
                ))}
              </div>
            )
          ) : photos.length === 0 ? (
            <EmptyState
              title={filtersOn ? "No photos match" : "No photos yet"}
              text={filtersOn ? "Tap Clear filters to see them all, or Add photos to put some here." : "Photos show up here as soon as someone adds one: on a complaint, a crew problem, an extra job, or from the sub portal. Have some already? Tap Add photos."}
              action={
                filtersOn ? (
                  <BigButton kind="second" onClick={clearFilters}>
                    Clear filters
                  </BigButton>
                ) : undefined
              }
            />
          ) : (
            <>
              {selecting ? (
                <p className="ph-select-bar" role="status">
                  Tap the photos to share ({pickedPhotos.length} of up to {MAX_SHARE} picked).{" "}
                  <button type="button" className="ui-link ph-clear" onClick={() => (setSelecting(false), setSelected(new Set()))}>
                    Cancel
                  </button>
                </p>
              ) : null}
              {groups.map((entry) => (
                <section key={entry.name} className="ph-group" aria-label={entry.name}>
                  <div className="ui-card-row">
                    <h2 className="ui-section-title">{entry.isAccount ? <AccountLink accountId={entry.accountId} name={entry.name} /> : entry.name}</h2>
                    <span className="ui-muted">
                      {entry.total} photo{entry.total === 1 ? "" : "s"}
                    </span>
                  </div>
                  {entry.pairs.map((pair) => (
                    <div key={`${pair.before.photo.id}-${pair.after.photo.id}`} className="ph-pair">
                      <Thumb photo={pair.before.photo} onOpen={() => tap(pair.before.photo, pair.before.index)} checked={selecting ? selected.has(pair.before.photo.id) : undefined} />
                      <Thumb photo={pair.after.photo} onOpen={() => tap(pair.after.photo, pair.after.index)} checked={selecting ? selected.has(pair.after.photo.id) : undefined} />
                    </div>
                  ))}
                  {entry.rest.length > 0 ? (
                    <div className="ph-grid">
                      {entry.rest.map((item) => (
                        <Thumb key={item.photo.id} photo={item.photo} onOpen={() => tap(item.photo, item.index)} checked={selecting ? selected.has(item.photo.id) : undefined} />
                      ))}
                    </div>
                  ) : null}
                </section>
              ))}
            </>
          )}

          <div ref={sentinel} aria-hidden="true" />
          {loadingMore ? <SkeletonList rows={1} /> : null}
          {account && more && !loadingMore ? (
            <BigButton kind="second" onClick={() => void loadMore()}>
              Show more photos
            </BigButton>
          ) : null}
        </>
      )}

      <Sheet open={picker === "account"} title="Show one account's photos" onClose={() => setPicker(null)}>
        <ul className="ui-picker-list">
          <li>
            <button type="button" className="ui-picker-option" aria-pressed={account === ""} onClick={() => (setAccount(""), setPicker(null))}>
              All accounts
            </button>
          </li>
          {accounts.map((entry) => (
            <li key={entry.name}>
              <button type="button" className="ui-picker-option" aria-pressed={account === entry.name} onClick={() => (setAccount(entry.name), setPicker(null))}>
                {accountTitle(entry.name)} ({entry.count})
              </button>
            </li>
          ))}
        </ul>
      </Sheet>

      <Sheet open={picker === "kind"} title="Show one kind of photo" onClose={() => setPicker(null)}>
        <ul className="ui-picker-list">
          <li>
            <button type="button" className="ui-picker-option" aria-pressed={kind === ""} onClick={() => (setKind(""), setPicker(null))}>
              Every issue
            </button>
          </li>
          {KINDS.map((entry) => (
            <li key={entry}>
              <button type="button" className="ui-picker-option" aria-pressed={kind === entry} onClick={() => (setKind(entry), setPicker(null))}>
                {entry}
              </button>
            </li>
          ))}
        </ul>
      </Sheet>

      <Sheet open={picker === "date"} title="Show photos from" onClose={() => setPicker(null)} closeLabel="Done">
        <ul className="ui-picker-list">
          {(["all", "today", "week", "month"] as DateChoice[]).map((choice) => (
            <li key={choice}>
              <button type="button" className="ui-picker-option" aria-pressed={dateChoice === choice} onClick={() => (setDateChoice(choice), setPicker(null))}>
                {choice === "all" ? "Any date" : DATE_LABEL[choice]}
              </button>
            </li>
          ))}
        </ul>
        <p className="ui-strong">Or pick dates</p>
        <Field label="From" type="date" optional value={from} onChange={(event) => (setFrom(event.target.value), setDateChoice("pick"))} />
        <Field label="To" type="date" optional value={to} onChange={(event) => (setTo(event.target.value), setDateChoice("pick"))} />
      </Sheet>

      {viewer !== null ? <Viewer photos={photos} index={viewer} onIndex={setViewer} onClose={() => setViewer(null)} onStar={starPhoto} onHide={hidePhoto} onShare={(photo) => void share([photo])} sharing={shareBusy} /> : null}
      {shareSheet}
    </Screen>
  );
}

export default function PhotosPage() {
  return (
    <Suspense fallback={null}>
      <PhotosContent />
    </Suspense>
  );
}
