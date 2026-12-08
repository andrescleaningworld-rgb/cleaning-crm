"use client";

// Routes: saved plans, "Plan my route" (today) and "Plan my week"
// (./week-editor.tsx, the same planner the Visits page and the Map open).
// Managers and the owner (app/api/route-plans checks). A planned route shows
// here to edit before it is saved; Save opens it at /routes/<id>.
// ?new=1 opens Plan my week, ?today=1 Plan my route.

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { BigButton, Card, EmptyState, ErrorBox, Screen } from "@/app/ui";
import { dayLabel, PlanWeekForm, savedAt, WeekEditor, type PlannedRoute } from "./week-editor";

type Summary = { id: number; weekStart: string; manager: string; onCalendar: boolean; updatedBy: string; updatedAt: string; dayCount: number; stopCount: number; firstDay?: string };

function RoutesScreen() {
  const params = useSearchParams();
  const [plans, setPlans] = useState<Summary[] | null>(null);
  const [error, setError] = useState("");
  const [planned, setPlanned] = useState<PlannedRoute | null>(null);
  const [form, setForm] = useState<"today" | "week" | null>(params.get("today") === "1" ? "today" : params.get("new") === "1" ? "week" : null);

  useEffect(() => {
    let alive = true;
    fetch("/api/route-plans", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { success?: boolean; error?: string; plans?: Summary[] }) => {
        if (!alive) return;
        if (data.success && data.plans) setPlans(data.plans);
        else setError(data.error || "The saved routes did not load.");
      })
      .catch(() => alive && setError("The saved routes did not load. Check the signal and refresh."));
    return () => {
      alive = false;
    };
  }, []);

  if (planned) {
    return (
      <Screen title={planned.plan.days.length === 1 && form === "today" ? "Plan my route" : "Plan my week"} subtitle="Move or remove stops, then Save. Nothing is saved until you do." onBack={() => setPlanned(null)}>
        <WeekEditor initial={planned.plan} note={planned.note} noPoint={planned.noPoint} />
      </Screen>
    );
  }

  return (
    <Screen
      title="Routes"
      subtitle="Accounts due for a visit, most overdue first, one area per day, in driving order. Plans create no visits (Bouncie logs the real stops)."
      backHref="/map"
      action={
        form ? undefined : (
          <div className="ui-actions-row">
            <BigButton kind="second" onClick={() => setForm("today")}>
              Plan my route
            </BigButton>
            <BigButton onClick={() => setForm("week")}>Plan my week</BigButton>
          </div>
        )
      }
    >
      {form ? <PlanWeekForm key={form} mode={form} onPlanned={setPlanned} /> : null}
      {error ? <ErrorBox title="Saved routes" text={error} /> : null}
      {plans && plans.length === 0 ? <EmptyState title="No saved plans yet" text="Tap Plan my route or Plan my week to make one." /> : null}
      {plans?.map((plan) => (
        <Card key={plan.id} href={`/routes/${plan.id}`} title={plan.dayCount === 1 && plan.firstDay ? dayLabel(plan.firstDay) : `Week of ${dayLabel(plan.weekStart)}`}>
          <p>
            {plan.manager || "All managers"} · {plan.dayCount} day{plan.dayCount === 1 ? "" : "s"} · {plan.stopCount} stop{plan.stopCount === 1 ? "" : "s"}
            {plan.onCalendar ? " · on Google Calendar" : ""}
          </p>
          <p className="ui-muted">
            Saved by {plan.updatedBy || "someone"} {savedAt(plan.updatedAt)}
          </p>
        </Card>
      ))}
    </Screen>
  );
}

export default function RoutesPage() {
  return (
    <Suspense fallback={null}>
      <RoutesScreen />
    </Suspense>
  );
}
