"use client";

// The account page's "Customer insights" card (lib/ava/insights.ts,
// /api/account-insights): the customer's mood (last 90 days, and which way it
// is going), repeat issues, the weekday complaints come on, how fast they get a
// first answer, check-in answers, and extra jobs by kind and season. Worked out
// from complaints, check-ins and extra jobs by counting; no AI reads what the
// customer wrote. Staff only (the account page is). Active accounts only.
// Extra-job dollars only for the owner (the API leaves them out for managers).

import { useEffect, useState } from "react";
import { Card, StatusPill, type StatusKind } from "@/app/ui";
import { niceDay } from "@/lib/subInsurance";

type Insights = {
  mood: { label: "Happy" | "Steady" | "Slipping" | "Unhappy" | "Quiet"; score: number; before: number; trend: "better" | "worse" | "same"; why: string; worsening: boolean };
  themes: { theme: string; last90: number; last365: number; repeat: boolean }[];
  weekday: { day: string; share: number; of: number } | null;
  firstAnswerHours: number | null;
  checkins: { last: { answer: string; day: string }[]; sent: number; answered: number };
  extraJobs: { last12: number; kinds: { kind: string; count: number }[]; seasonal: string[]; spend12: number | null };
  complaints: { last90: number; last365: number };
};

const MOOD_KIND: Record<Insights["mood"]["label"], StatusKind> = { Happy: "done", Steady: "done", Slipping: "waiting", Unhappy: "needs-you", Quiet: "off" };
const ANSWER: Record<string, string> = { great: "Great", up: "Great", ok: "OK", attention: "Needs attention", down: "Needs attention", "": "No answer" };
const hoursText = (hours: number) => (hours < 24 ? `${hours} hours` : `${Math.round((hours / 24) * 10) / 10} days`);

export default function CustomerInsights({ accountId, active }: { accountId: string; active: boolean }) {
  const [data, setData] = useState<Insights | null>(null);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    fetch(`/api/account-insights?accountId=${encodeURIComponent(accountId)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((json: { success?: boolean; insights?: Insights }) => alive && setData(json.success ? (json.insights ?? null) : null))
      .catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, [accountId, active]);

  if (!active || !data) return null;
  const { mood } = data;
  const repeats = data.themes.filter((t) => t.repeat);
  const others = data.themes.filter((t) => !t.repeat).slice(0, 4);

  return (
    <Card
      title="Customer insights"
      right={
        <StatusPill kind={MOOD_KIND[mood.label]}>
          {mood.label}
          {mood.trend === "worse" ? " ↓" : mood.trend === "better" ? " ↑" : ""}
        </StatusPill>
      }
    >
      <div className="ui-stack">
        <p>
          <strong>Mood: {mood.label}</strong>
          {mood.trend === "worse" ? " and getting worse" : mood.trend === "better" ? " and getting better" : ""}. {mood.why}
        </p>

        {repeats.length ? (
          <p>
            <strong>Keeps coming up:</strong> {repeats.map((t) => `${t.theme} (${t.last90} in 90 days)`).join(", ")}.
          </p>
        ) : null}
        {others.length ? (
          <p className="ui-muted">Complaint topics this year: {others.map((t) => `${t.theme} ${t.last365}`).join(", ")}.</p>
        ) : null}
        {data.complaints.last365 === 0 ? <p className="ui-muted">No complaints in the last 12 months.</p> : null}
        {data.weekday ? (
          <p className="ui-muted">
            {data.weekday.share}% of their complaints ({data.weekday.of} this year) come on {data.weekday.day}s: check the cleaning the night before.
          </p>
        ) : null}
        {data.firstAnswerHours !== null ? <p className="ui-muted">Complaints got a first answer in {hoursText(data.firstAnswerHours)} on average.</p> : null}

        {data.checkins.sent ? (
          <p className="ui-muted">
            Check-ins: answered {data.checkins.answered} of {data.checkins.sent} this year. Latest:{" "}
            {data.checkins.last.map((k) => `${ANSWER[k.answer] ?? k.answer} (${niceDay(k.day)})`).join(", ")}.
          </p>
        ) : (
          <p className="ui-muted">No check-ins sent this year.</p>
        )}

        {data.extraJobs.last12 ? (
          <p className="ui-muted">
            {data.extraJobs.last12} extra {data.extraJobs.last12 === 1 ? "job" : "jobs"} in 12 months: {data.extraJobs.kinds.map((k) => `${k.kind} ${k.count}`).join(", ")}
            {data.extraJobs.spend12 !== null ? ` · $${data.extraJobs.spend12.toLocaleString("en-US")}` : ""}.
          </p>
        ) : (
          <p className="ui-muted">No extra jobs in 12 months.</p>
        )}
        {data.extraJobs.seasonal.map((line) => (
          <p key={line}>
            <strong>Idea:</strong> {line}
          </p>
        ))}
        <p className="ui-muted" style={{ fontSize: "0.85em" }}>
          Worked out from complaints, check-in answers and extra jobs. Staff only.
        </p>
      </div>
    </Card>
  );
}
