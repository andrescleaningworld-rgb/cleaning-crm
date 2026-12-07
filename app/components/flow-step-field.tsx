"use client";

// "Which step?" on a New Account Onboarding to-do (To-Do page, quick to-do,
// Pin Board add). Shows only for that type, for an account still setting up,
// once migration 110 is in. The to-do is then linked to the step: the step
// done closes it, and the to-do done marks the step done (lib/pg/flow-todo-links.ts).

import { useEffect, useState } from "react";
import { SelectField } from "@/app/ui";

export const ONBOARDING_TYPE = "New Account Onboarding";

export default function FlowStepField({ accountId, taskType, value, onChange, disabled }: { accountId: string; taskType: string; value: string; onChange: (step: string) => void; disabled?: boolean }) {
  const [steps, setSteps] = useState<{ key: string; label: string }[]>([]);
  const [current, setCurrent] = useState("");
  const wanted = taskType === ONBOARDING_TYPE && Boolean(accountId);

  useEffect(() => {
    let live = true;
    if (!wanted) {
      setSteps([]);
      if (value) onChange("");
      return;
    }
    fetch(`/api/account-flow?stepsFor=${encodeURIComponent(accountId)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { step?: string | null; steps?: { key: string; label: string }[] }) => {
        if (!live) return;
        const list = data.steps ?? [];
        setSteps(list);
        setCurrent(data.step ?? "");
        // Starts on the step the account is on now (once; "None" stays None).
        onChange(data.step && list.some((s) => s.key === data.step) ? data.step : "");
      })
      .catch(() => {
        if (live) setSteps([]);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the account or type changes, never on each pick
  }, [wanted, accountId]);

  if (!wanted || !steps.length) return null;
  return (
    <SelectField label="Which step?" optional value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
      <option value="">None</option>
      {steps.map((step) => (
        <option key={step.key} value={step.key}>
          {step.label}
          {step.key === current ? " (now)" : ""}
        </option>
      ))}
    </SelectField>
  );
}
