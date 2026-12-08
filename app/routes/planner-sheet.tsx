"use client";

// The route planner (./week-editor.tsx) in a panel, for the Visits page and
// the Map: "Plan my route" (today) or "Plan my week". The same form, the same
// editor and the same Save as the Routes page (app/api/route-plans); a saved
// plan shows on Routes too. No Muse.

import { useState } from "react";
import { BigButton, Sheet } from "@/app/ui";
import { PlanWeekForm, WeekEditor, type PlannedRoute } from "./week-editor";

export type PlannerMode = "today" | "week";

export default function RoutePlannerSheet({ mode, onClose }: { mode: PlannerMode | null; onClose: () => void }) {
  const [planned, setPlanned] = useState<PlannedRoute | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);

  function close() {
    setPlanned(null);
    setSavedId(null);
    onClose();
  }

  return (
    <Sheet
      open={mode !== null}
      title={mode === "today" ? "Plan my route" : "Plan my week"}
      text={planned ? "Move or remove stops, then Save. Nothing is saved until you do." : "Accounts due for a visit, most overdue first, one area per day, in driving order."}
      onClose={close}
    >
      {mode && !planned ? <PlanWeekForm key={mode} mode={mode} onPlanned={setPlanned} /> : null}
      {mode && planned ? (
        <>
          <WeekEditor key={planned.plan.weekStart + planned.plan.days.length} initial={planned.plan} note={planned.note} noPoint={planned.noPoint} onSaved={setSavedId} />
          <div className="ui-actions-row">
            {savedId !== null ? (
              <BigButton kind="second" href={`/routes/${savedId}`}>
                Open it on Routes
              </BigButton>
            ) : (
              <BigButton kind="quiet" onClick={() => setPlanned(null)}>
                Change the settings
              </BigButton>
            )}
          </div>
        </>
      ) : null}
    </Sheet>
  );
}
