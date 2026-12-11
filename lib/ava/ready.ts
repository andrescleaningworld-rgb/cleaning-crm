// Is migration 117 (Ava's tables) in this database? Server only.
// Before it runs, everything that needs its tables quietly does nothing:
// Ava answers as before, the nightly check does not run, the Approve/Reject
// list is empty. The answer is kept once it is yes (tables do not go away).

import { getSql } from "@/lib/db";

let ready = false;

export async function avaTablesReady(): Promise<boolean> {
  if (ready) return true;
  try {
    const rows = (await getSql()`
      SELECT to_regclass('public.ava_findings') IS NOT NULL
         AND to_regclass('public.ava_suggestions') IS NOT NULL
         AND to_regclass('public.ava_questions') IS NOT NULL
         AND to_regclass('public.ava_nightly_runs') IS NOT NULL
         AND to_regclass('public.ava_sub_scores') IS NOT NULL AS ok
    `) as { ok: boolean }[];
    ready = rows[0]?.ok === true;
  } catch {
    ready = false;
  }
  return ready;
}
