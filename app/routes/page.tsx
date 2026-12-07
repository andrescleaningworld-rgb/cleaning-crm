"use client";

// Routes: saved week plans and "Plan my week" (./week-editor.tsx). Managers
// and the owner (app/api/route-plans checks). A planned week shows here to
// edit before it is saved; Save opens it at /routes/<id>.

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { BigButton, Card, EmptyState, ErrorBox, Screen } from "@/app/ui";
import { dayLabel, PlanWeekForm, savedAt, WeekEditor, type EditorPlan } from "./week-editor";

type Summary = { id: number; weekStart: string; manager: string; onCalendar: boolean; updatedBy: string; updatedAt: string; dayCount: number; stopCount: number };

function RoutesScreen() {
  const params = useSearchParams();
  const [plans, setPlans] = useState<Summary[] | null>(null);
  const [error, setError] = useState("");
  const [planned, setPlanned] = useState<{ plan: EditorPlan; note: string } | null>(null);
  const [showForm, setShowForm] = useState(params.get("new") === "1");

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
      <Screen title="Plan my week" subtitle="Move or remove stops, then Save. Nothing is saved until you do." onBack={() => setPlanned(null)}>
        <WeekEditor initial={planned.plan} note={planned.note} />
      </Screen>
    );
  }

  return (
    <Screen
      title="Routes"
      subtitle="Week plans: accounts due for a visit, one area per day, in driving order. Plans create no visits (Bouncie logs the real stops)."
      backHref="/map"
      action={showForm ? undefined : <BigButton onClick={() => setShowForm(true)}>Plan my week</BigButton>}
    >
      {showForm ? <PlanWeekForm onPlanned={(plan, note) => setPlanned({ plan, note })} /> : null}
      {error ? <ErrorBox title="Saved routes" text={error} /> : null}
      {plans && plans.length === 0 ? <EmptyState title="No saved week plans yet" text="Tap Plan my week to make one." /> : null}
      {plans?.map((plan) => (
        <Card key={plan.id} href={`/routes/${plan.id}`} title={`Week of ${dayLabel(plan.weekStart)}`}>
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
