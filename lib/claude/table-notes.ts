// What our tables MEAN, in plain English, for Ask Claude's instructions. The
// column list itself is made from the live database (lib/claude/readonly-db.ts
// tableGuide); this adds what a column list can't say: our words, and the
// rules the pages use when they count things. Keep each line short and true;
// when a page's rule changes, change it here too.

export const TABLE_NOTES = `
OUR WORDS
- "Today", "this week", dates: New York time. Queries already run in America/New_York, so current_date and now() are New York's.
- "Stops" = Bouncie stops: bouncie_stops (one row per time a tracked vehicle parked near an account). Leave out drive-bys: status = 'short' or a stay under 5 minutes (departed_at - arrived_at < interval '5 minutes'). status 'waiting' = still parked or not checked yet; 'visit' = it became a logged visit; 'off' = the place is ignored (office, ignore list). Whose stop: bouncie_stops.staff_id -> staff.id (staff.name, e.g. "Greg"). The account: bouncie_stops.account_id -> accounts.id. Times are timestamptz (compare with current_date in New York).
- "Visits" = logged manager visits: the visits table (visit_date, visit_type, completed_by = the manager's name, notes, account_ref -> accounts.id). A visit COUNTS only when COALESCE(review_status,'') NOT IN ('pending','dismissed') and it is not deleted (deleted_at IS NULL when that column exists). 'pending' = a Bouncie auto visit waiting for review. Sub visits from the sub portal are subcontractor_visits, a different thing: say which one you mean.
- "Subs" = subcontractor cleaning companies: subcontractors (company_name, contact_name, phone, status). The account's sub: accounts.subcontractor_id.
- "Managers" = our staff who manage accounts: staff with role 'Manager' (staff.active). accounts.manager_id -> managers.id (managers.name, managers.staff_id -> staff.id); accounts.manager_raw is the old typed name.

ACCOUNTS
- accounts: one row per customer location. Live accounts only: NOT is_test AND (to_jsonb(accounts)->>'deleted_at') IS NULL. status_key is the lowercased status: 'active', 'paused', 'cancelled', 'inactive' (status is as typed). "Active accounts" = status_key = 'active'.
- Names are matched loosely: use ILIKE '%word%' on account_name, and say which one you used when several match.
- account_updates: notes / updates on an account (the account page's Updates).
- account_flows / account_flow_events: new accounts going through the 8 setup steps.
- account_risk_flags: At risk flags.

WORK AND PROBLEMS
- complaints: status 'Open', 'In Progress', 'Pending', 'Needs Attention' are open; 'Closed…', 'Resolved…' (also 'Resolved by Sub') and 'Merged…' are closed. "Open complaints" = NOT (status ILIKE 'closed%' OR status ILIKE 'resolved%' OR status ILIKE 'merged%'). complaint_date (date), issue (what is wrong), priority, assigned_to (manager), account_ref -> accounts.id. complaint_events: its history.
- extra_jobs: one-off jobs sold on top of the cleaning. status (e.g. Set up, Scheduled, Done, Cancelled), job_date, description, sub_name (or in-house), sold_by.
- cw_now_tasks: CW Now to-dos sent to a sub. Open = status NOT IN ('done','cancelled'). due_date, task, account_name, sub_name.
- todos: the office To-Do list (status, due_date, assigned_to).
- Pin Board papers: handoff_items with board_pinned_at IS NOT NULL AND board_done_at IS NULL (board_square = the staff id whose square, '' = the shared square). The pin_board lookup reads the whole board the way the page shows it: prefer it.
- sub_supply_orders: supplies ordered by subs. status is one of New, Needs Review, Approved, Pending / In Progress, Completed, Denied, Cancelled (older rows may say Delivered = Completed). Open = not Completed / Denied / Cancelled.
- portal_requests: requests customers sent from the customer portal.
- customer_checkins: the monthly check-in emails and the customers' answers.

PEOPLE, VEHICLES, THINGS
- bouncie_vehicles: tracked vehicles (nickname, staff_id = who drives it). bouncie_trips: their trips.
- equipment (+ equipment_categories, equipment_checkouts, equipment_repairs, equipment_parts): our equipment and who has it.
- sub_schedules: which sub cleans which account, on which days and times.
- sms_sends: texts the CRM sent. email_log: emails the CRM sent.
- activity_log: who did what in the CRM.
`.trim();
