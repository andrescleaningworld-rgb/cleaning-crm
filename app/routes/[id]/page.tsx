"use client";

// One saved week plan (./../week-editor.tsx): stops read fresh from the
// accounts; move, remove, add, Save, Google Maps per day, Archive.

import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ErrorBox, Screen, SkeletonList } from "@/app/ui";
import { WeekEditor, type EditorPlan, type EditorStop } from "../week-editor";

type SavedPlan = Omit<EditorPlan, "days"> & { id: number; days: { date: string; accountIds: string[] }[] };

function SavedWeek() {
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const [plan, setPlan] = useState<EditorPlan | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    fetch(`/api/route-plans/${encodeURIComponent(params.id)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { success?: boolean; error?: string; plan?: SavedPlan; stops?: Record<string, EditorStop> }) => {
        if (!alive) return;
        if (!data.success || !data.plan) return setError(data.error || "The plan did not load.");
        const stops = data.stops ?? {};
        setPlan({
          ...data.plan,
          days: data.plan.days.map((day) => ({ date: day.date, stops: day.accountIds.map((id) => stops[id]).filter((stop): stop is EditorStop => Boolean(stop)) })),
        });
      })
      .catch(() => alive && setError("The plan did not load. Check the signal and refresh."));
    return () => {
      alive = false;
    };
  }, [params.id]);

  const note = search.get("calendar") === "failed" ? "Saved, but the calendar did not update. Save again to retry." : "Saved ✓";
  return (
    <Screen title={plan?.days.length === 1 ? "Route plan" : "Week plan"} subtitle="Move or remove stops, then Save." backHref="/routes">
      {error ? <ErrorBox title="Week plan" text={error} /> : null}
      {!plan && !error ? <SkeletonList /> : null}
      {plan ? <WeekEditor key={plan.version} initial={plan} note={search.get("calendar") || search.get("saved") ? note : ""} /> : null}
    </Screen>
  );
}

export default function SavedWeekPage() {
  return (
    <Suspense fallback={null}>
      <SavedWeek />
    </Suspense>
  );
}
