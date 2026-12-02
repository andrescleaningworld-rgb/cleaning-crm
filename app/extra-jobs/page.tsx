"use client";

// Extra Jobs: every one-time job a customer asked for, from "Set up" to
// "Ready to invoice". The office's "New" list is the Set up tab; its
// "Ready to invoice" list is the second tab. Finished "No charge to
// customer" jobs (migration 098) are never invoiced: they have their own
// "Sub pay only" tab. Cancelled jobs keep their own tab, with why. Staff only.

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AddButton, BigButton, EmptyState, ErrorBox, Field, Screen, SkeletonList, StatusPill, Tabs } from "@/app/ui";
import { ESTIMATE_BADGE, EXTRA_JOBS_RULE, NO_CHARGE, dayLabel, jobMatches, priceLabel, statusLabel, subLabel, type ExtraJob } from "@/lib/extraJobs";
import AccountLink from "../components/AccountLink";
import { AccountScopeBar, useAccountScope } from "../components/account-scope";
import styles from "./extra-jobs.module.css";

type Tab = "setup" | "done" | "subPayOnly" | "cancelled" | "all";

/** Which tab a job is in: a done No charge job is "Sub pay only", never "Ready to invoice". */
const tabOf = (job: ExtraJob): Exclude<Tab, "all"> => (job.status === "done" && job.noCharge ? "subPayOnly" : job.status);
type State = "loading" | "off" | "failed" | "ready";

export default function ExtraJobsPage() {
  const [state, setState] = useState<State>("loading");
  const [allJobs, setJobs] = useState<ExtraJob[]>([]);
  // Opened from an account's page (?accountId=): only that account's jobs, with a way back.
  const scope = useAccountScope();
  const jobs = useMemo(() => (scope.active ? allJobs.filter((job) => scope.matches(job.accountId, job.accountName)) : allJobs), [allJobs, scope]);
  const [tab, setTab] = useState<Tab>("setup");
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/extra-jobs", { cache: "no-store" });
      const body = (await response.json()) as { success?: boolean; ready?: boolean; jobs?: ExtraJob[] };
      if (!response.ok || body.success !== true) throw new Error("failed");
      if (body.ready !== true) return setState("off");
      setJobs(body.jobs ?? []);
      setState("ready");
    } catch {
      setState("failed");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(
    () => ({
      setup: jobs.filter((job) => tabOf(job) === "setup").length,
      done: jobs.filter((job) => tabOf(job) === "done").length,
      subPayOnly: jobs.filter((job) => tabOf(job) === "subPayOnly").length,
      cancelled: jobs.filter((job) => tabOf(job) === "cancelled").length,
    }),
    [jobs]
  );
  // Searching looks in every tab at once: someone with a WO number in hand should not have to guess the tab.
  const searching = search.trim() !== "";
  const shown = searching ? jobs.filter((job) => jobMatches(job, search)) : tab === "all" ? jobs : jobs.filter((job) => tabOf(job) === tab);

  return (
    <Screen title="Extra Jobs" addAction={<AddButton href="/extra-jobs/new">Extra job</AddButton>}>
      <AccountScopeBar scope={scope} what="extra jobs" />
      <p className={styles.rule}>{EXTRA_JOBS_RULE}</p>

      <div className={styles.topButtons}>
        <BigButton kind="second" href="/extra-jobs/pay">
          Extra jobs to pay
        </BigButton>
      </div>

      {state === "loading" ? (
        <SkeletonList rows={3} />
      ) : state === "off" ? (
        <EmptyState title="Not set up here yet" text="Extra Jobs works once this database has its tables." />
      ) : state === "failed" ? (
        <ErrorBox title="The extra jobs did not load." onRetry={() => void load()} />
      ) : (
        <>
          <Field
            label="Find an extra job"
            hint="Job number, Customer WO #, Estimate #, account, the job or the sub."
            type="search"
            autoComplete="off"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {searching ? (
            <p className="ui-muted" role="status">
              {shown.length === 1 ? "1 extra job found" : `${shown.length} extra jobs found`}, in every tab.
            </p>
          ) : null}
          <Tabs
            tabs={[
              { value: "setup", label: `Set up (${counts.setup})` },
              { value: "done", label: `Ready to invoice (${counts.done})` },
              // Only once there is one (migration 098 and a finished No charge job), so the tabs stay as they were until then.
              ...(counts.subPayOnly > 0 || tab === "subPayOnly" ? [{ value: "subPayOnly" as const, label: `Sub pay only (${counts.subPayOnly})` }] : []),
              { value: "cancelled", label: `Cancelled (${counts.cancelled})` },
              { value: "all", label: `All (${jobs.length})` },
            ]}
            value={tab}
            onChange={setTab}
            label="Which extra jobs"
          />

          {shown.length === 0 ? (
            <EmptyState
              title={searching ? "No extra job matches" : tab === "setup" ? "No extra jobs waiting" : tab === "done" ? "Nothing ready to invoice" : tab === "subPayOnly" ? "No sub pay only jobs" : tab === "cancelled" ? "No cancelled jobs" : "No extra jobs yet"}
              text={
                searching
                  ? "Check the number or the name, or clear the search."
                  : tab === "done"
                  ? "A job shows here when its manager marks it Done with an after photo."
                  : tab === "subPayOnly"
                  ? "A No charge to customer job shows here once it is done. Do not invoice it; the sub is paid as usual."
                  : tab === "cancelled"
                    ? "A cancelled job shows here, with who cancelled it and why."
                    : "Tap Extra job to set one up. It takes under a minute."
              }
              icon={tab === "setup" ? "check" : "inbox"}
            />
          ) : (
            <ul className={styles.list}>
              {shown.map((job) => (
                <li key={job.id}>
                  <Link href={`/extra-jobs/${job.id}`} className={`${styles.job} ${job.status === "done" ? styles.jobDone : job.status === "cancelled" ? styles.jobCancelled : ""}`}>
                    <span className={styles.jobTop}>
                      <span className={styles.number}>
                        {job.jobNumber}
                        {job.woNumber ? <span className={styles.wo}> · WO {job.woNumber}</span> : null}
                        {job.estimates.length > 0 ? <span className={styles.estimateBadge}>{ESTIMATE_BADGE}</span> : null}
                        {job.noCharge ? <span className={styles.noChargeTag}>{NO_CHARGE}</span> : null}
                      </span>
                      <StatusPill kind={job.status === "done" ? "done" : job.status === "cancelled" ? "off" : "waiting"}>{statusLabel(job)}</StatusPill>
                    </span>
                    <span className={styles.jobName}>
                      <AccountLink nested accountId={job.accountId} name={job.accountName} />
                    </span>
                    <span className={styles.jobWhat}>{job.description}</span>
                    <span className={styles.jobFacts}>
                      {dayLabel(job.jobDate)} · {subLabel(job)} · {priceLabel(job)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Screen>
  );
}
