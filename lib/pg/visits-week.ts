// "Visits this week" on the office TV (app/api/board/tv). Server only.
//
// Counts only: the total from Monday to today (office time, Eastern), the
// count per person (first name), and the same days of last week. No account,
// address, place or vehicle position.
//
// A quick at-a-glance number for Jon, so it counts every visit: typed-in ones
// and Bouncie auto visits, INCLUDING auto visits still waiting for review
// (Andres, Dec 4 2026). Only ones marked "Not a visit" are left out. This is
// the one place pending auto visits count; everywhere else uses COUNTED_VISIT
// (lib/pg/visit-counted.ts).

import { getSql } from "@/lib/db";

export type VisitsWeek = {
  /** Monday to today. */
  total: number;
  /** Monday to the same weekday, last week. */
  lastWeek: number;
  /** This week, highest first. */
  people: { name: string; count: number }[];
};

/** `today` is the office day, YYYY-MM-DD (lib/cleanings.ts officeDay). */
export async function visitsThisWeek(today: string): Promise<VisitsWeek> {
  const rows = (await getSql().query(
    `WITH b AS (SELECT $1::date AS today, $1::date - (extract(isodow FROM $1::date)::int - 1) AS monday)
     SELECT COALESCE(NULLIF(split_part(btrim(COALESCE(st.name, v.completed_by, '')), ' ', 1), ''), 'Other') AS who,
            count(*) FILTER (WHERE v.visit_date BETWEEN b.monday AND b.today)::int AS this_week,
            count(*) FILTER (WHERE v.visit_date BETWEEN b.monday - 7 AND b.today - 7)::int AS last_week
     FROM visits v CROSS JOIN b
     LEFT JOIN staff st ON st.id = to_jsonb(v)->>'completed_by_staff_id'
     WHERE v.visit_date BETWEEN b.monday - 7 AND b.today AND COALESCE(to_jsonb(v)->>'review_status', '') <> 'dismissed' AND (to_jsonb(v)->>'deleted_at') IS NULL
     GROUP BY 1`,
    [today]
  )) as { who: string; this_week: number; last_week: number }[];
  const people = rows
    .filter((row) => Number(row.this_week) > 0)
    .map((row) => ({ name: row.who, count: Number(row.this_week) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return {
    total: people.reduce((sum, person) => sum + person.count, 0),
    lastWeek: rows.reduce((sum, row) => sum + Number(row.last_week), 0),
    people,
  };
}
