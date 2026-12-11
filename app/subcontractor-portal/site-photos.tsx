"use client";

// The sub portal's "Site photos" on the selected account: the setup wizard's
// photos the office shares with the team (GET /api/subcontractor-portal/site-photos).
// Only while the account is this sub's. Each photo loads through the portal
// login (no public links). Shows nothing when there are none.

import { useEffect, useState } from "react";
import type { UiLang } from "@/app/ui/words";

const WORDS: Record<UiLang, { title: string; text: string }> = {
  en: { title: "Site photos", text: "Photos of the site from the office. Tap one to see it bigger." },
  es: { title: "Fotos del sitio", text: "Fotos del sitio que mandó la oficina. Toque una para verla más grande." },
  pt: { title: "Fotos do local", text: "Fotos do local enviadas pelo escritório. Toque em uma para ver maior." },
};

type Photo = { id: number; label: string };

export default function SitePhotos({ accountId, lang }: { accountId: string; lang: UiLang }) {
  const words = WORDS[lang] ?? WORDS.en;
  // Kept with the account they belong to, so another account never shows them.
  const [loaded, setLoaded] = useState<{ accountId: string; photos: Photo[] }>({ accountId: "", photos: [] });

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    fetch(`/api/subcontractor-portal/site-photos?accountId=${encodeURIComponent(accountId)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { success?: boolean; photos?: Photo[] }) => alive && data.success && setLoaded({ accountId, photos: data.photos ?? [] }))
      // Best effort: the box just does not show.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [accountId]);

  const photos = loaded.accountId === accountId ? loaded.photos : [];
  if (photos.length === 0) return null;
  return (
    <div className="ui-card mt-4" aria-label={words.title}>
      <p className="ui-strong">📷 {words.title}</p>
      <p className="ui-muted">{words.text}</p>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {photos.map((photo) => (
          <a key={photo.id} href={`/api/subcontractor-portal/site-photos/${photo.id}`} target="_blank" rel="noopener noreferrer" className="block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/subcontractor-portal/site-photos/${photo.id}?size=thumb`} alt={photo.label} loading="lazy" className="aspect-square w-full rounded-xl object-cover" />
            <span className="ui-muted block text-center">{photo.label}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
