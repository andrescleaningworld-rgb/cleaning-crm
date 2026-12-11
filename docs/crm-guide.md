# Cleaning World CRM: a plain-English guide

Written Dec 8, 2026 from the code on `main` (pages in `app/`, API routes in
`app/api/`, database changes in `db/migrations/001`–`111`). It explains what
the app is for, who uses each part, and how the parts connect. It is meant for
a person or an AI assistant who is new to the app.

**Ava reads this guide** (lib/claude/guide.ts) to answer "how do I…" and
"what is…" questions, together with the staff Help page (lib/helpContent.ts).
When a page or feature changes, change this guide and Help in the same work
(see CLAUDE.md). Section 5 is left out of what Ava reads.

No secrets, keys, passwords or real customer data are in this guide.

The company rule, shown at the top of the staff Help page:
**"If it's not in the app, it does not exist!"**

---

## 1. The big picture

Cleaning World is a commercial cleaning company. It sells cleaning contracts
to businesses ("accounts"), and the cleaning itself is done by
**subcontractors** ("subs"). Each sub runs one or more crews. The CRM is
where the office keeps everything about this work: accounts, subs, schedules,
complaints, visits, supplies, extra jobs, sales and photos.

The app is a Next.js web app on Vercel with a Postgres database (Neon). It
works on desktop and phone. It replaced a set of Google Sheets and Apps
Scripts in October 2026; some of that old code is still in place behind
switches (see section 5).

### Who uses it

| Who | How they get in | What they see |
|---|---|---|
| **Owner** | Staff login | Everything, plus owner-only settings (Markate connection, TV links, Activity Log, some cleanups). |
| **Managers** | Staff login (role "manager") | Their accounts, their square on the Pin Board, all daily work pages. Each account has one manager. |
| **Inside staff / office** | Staff login | The same staff pages. Settings → Team decides which office steps are theirs. |
| **Subs** | Sub portal (`/subcontractor-portal`), log in with email | Their accounts, schedules, to-dos, insurance (COI), shared documents, supply orders, complaints to review. |
| **Crews** (the people cleaning) | A personal **CW Now** link sent by WhatsApp. No login. | The building name, the checklist, Send photos, order supplies, report a problem. Nothing else about the account. |
| **Customers** | Customer portal (`/portal`), invited by email | Their cleanings, photos, report a problem, requests, complaint status. Check-in emails need no login. |
| **Warehouse users** | Shared tablet (`/equipment-check/...`), name + PIN | Check equipment and vans out and back in. |
| **Office TV** | Paired once with a code (`/tv`) | The Pin Board, calendar and slideshow. Account names only, never money or notes. |

The side menu for staff has four groups: **Daily** (Board, Accounts center,
Photos, To-Do, Sub Center), **Work** (Complaints, Visits, Extra Jobs,
Supplies, Supply Orders, CW Now), **Office** (Overview, Sales, Reports,
Documents, Equipment, Bouncie, Map, Routes, Portal Requests, Notifications,
Email log, Email Blast), then **Settings** and **Help** at the bottom. The
round **Ava** button (the AI assistant) is on most staff pages.

### How work flows through the app (the main chains)

1. **New customer:** Markate estimate accepted → shows in **New accounts →
   From Markate** and on the Board's "New accepted" square → **Start new
   account** (form filled from Markate) → account saved → paper on the
   manager's **Pin Board** square → **8 new-account steps** (pizza tracker) →
   step 8 done → account is **Active** ("Live").
2. **Sub says yes:** step 2 sends the offer → the sub answers in the **sub
   portal** → their **sub schedule** is made from the account's cleaning
   schedule → cleanings appear on the Board **Calendar**.
3. **Crew works:** office sets up **CW Now** for the account → each crew
   person gets a WhatsApp link → they send checklists and photos → photos land
   in **Photos** and the customer portal; supply requests land in **Supplies →
   New orders**; problems and missed checklists become **pins**.
4. **Something goes wrong:** a complaint comes in (staff, customer portal,
   check-in answer "Needs attention") → **Complaints** → the sub is notified
   and asked to fix it → it lowers the **sub score** → the sub score feeds
   the **Cleaning World Score** and the account's **At risk** flag.
5. **Extra work:** an **extra job** is set up → office email + a **sale** with
   commission → job done (with after photo) → **Ready to invoice** → sub pay
   in **Extra jobs to pay**.
6. **Manager visits:** visits are logged by hand or come in automatically from
   **Bouncie** (company vehicles) and wait for review → visits drive **Last
   visited**, **At risk** and the **Not visited** check-in tiles.

---

## 2. Features, page by page

Each entry says what it is for, who uses it, the main actions, and what it
connects to.

### 2.1 Daily

#### Pin Board (`/board`)
- **For:** the office's shared to-do wall. Every person has a **square**; work
  arrives as **papers** (pins) in the right square.
- **Who:** managers, office, owner. Also shown on the office TV.
- **Main actions:** **My square**; tap a paper → **Got it** (I own it) →
  **Done**. **Pin something** by hand. **Done tray** (last few days) and
  **Archive** (everything older); nothing is ever deleted, and papers can be
  pinned back. Yellow = on the board too long. Tabs: Board, **Calendar**
  (today's cleanings, mark **Cleaned / Missed**, holidays and company events),
  list and print views, **Sub to-dos**.
- **Connects to:** almost everything pins here: new accounts (with their step
  tracker and the step 8 follow-up box), complaints, supply orders, extra jobs
  (the popup has **Done ✓**), price reviews, check-in answers, CW Now problems
  and missed checklists, vehicle oil reminders, Ava's nightly papers, "Fill in sub pay" papers from
  the Markate extra-work import, SMS credit warnings. Many pages have their own
  **📌 Pin to board** button.
- **TV:** `/tv` shows a pairing code; the owner types it in Settings → TV
  links. The TV also runs a picture **slideshow** (Google Drive folder +
  photos starred in Photos) when the board is idle, and a "Visits this week"
  panel.

#### Accounts center (`/accounts-center`, `/accounts`, `/accounts/[id]`)
- **For:** everything about customer accounts.
- **Who:** managers, office, owner.
- **Tabs:** All accounts (search, quick filters Active / Need you / At risk /
  Cancelled / My accounts, Filter and sort, Last visited), **New accounts**
  (the step board + From Markate + owner cleanups), **Updates**, **Keys**,
  **Transfers**, **Missing emails** (with "Find emails in Markate"), **Time on
  site**, **Check-ins**.
- **Account page** (`/accounts/[id]`): the Snapshot banner (address, contact,
  manager, sub, price, schedule, badges), the new-account steps (pizza
  tracker), onboarding checklist / setup wizard, cleaning schedule, documents
  (📎), keys and alarm, notes for sub, change history (price & frequency),
  at-risk card, **Customer insights** card (see below), customer check-ins, CW Now card, photos, recordings, Muse
  **Summary**, portal access and **View as customer**, buttons to add a visit,
  complaint, sale, extra job, to-do or update (they return to the account).
- **Snapshot Contact line** (under the schedule): the customer's main
  contact's name and phone. Tap the number to call; **Text** opens a text
  message. With more contacts it says **+1 more** (or +2…), which opens the
  Contacts card. No name or phone saved: **Not on file · Add** (opens Edit
  Account).
- **Site photos for the sub:** the onboarding wizard's site survey photos
  show to the sub assigned to the account right now, in the sub portal (My
  Accounts → the account → **Site photos**). Each photo has a **Hide from
  team** box in the wizard; photos labeled alarm, keys or code (alarma,
  llaves, código) start hidden. When the account moves to another sub, the
  old sub stops seeing them at once. The photos open only through the sub
  portal login (no public links).
- **Customer insights** (account page, active accounts, staff only): the
  customer's **mood** over the last 90 days (Happy / Steady / Slipping /
  Unhappy, or Quiet when there is nothing to go on) and whether it is getting
  better or worse than the 90 days before; **Keeps coming up** (the same issue
  2+ times in 90 days); complaint topics this year; the weekday most
  complaints come on; how fast complaints get a first answer; check-in
  answers; extra jobs by kind, and an **Idea** when they order the same kind
  in the same season two years running. Mood points: check-in Great +2, OK 0,
  Needs attention −3; complaint −2 (High/Urgent −3; Not valid 0, Subjective
  half); extra job +1. Topics come from fixed English and Spanish word lists
  (restroom/baño, trash/basura, floors/piso, dust/polvo, windows/ventanas,
  kitchen/cocina, lights/luces, supplies/suministros…); no AI reads what the
  customer wrote. Extra-job dollars only for the owner. Ava answers "how's …
  feeling?" from it (managers: their own accounts only).
- **Add / Edit account** (`/accounts/new`, `/accounts/[id]/edit`): one form.
  The **New customer** switch on = a new sale with the 8 steps; off = an
  account we already clean (pick the status, no steps). Order: address →
  cleaning schedule → sub. The schedule picker is the only place to set days,
  frequency and time.
- **Badges:** gold **Ready to start** when the onboarding checklist is
  complete; green **Active** once the account is Active.
- **Connects to:** Pin Board, sub portal, CW Now, Photos, Visits, Complaints,
  Sales, Extra Jobs, Markate, customer portal.

#### New-account steps (the "pizza tracker")
Eight steps, shown on the account page, the New accounts board and the Board
popup. The big green button is always the current step.

| Step | Who | What |
|---|---|---|
| 1. Send welcome packet | Manager | Emails the customer the Welcome Packet. |
| 2. Choose subcontractor | Manager | Picks a sub and sends the offer. |
| 3. Confirm availability | Sub | Says Yes / No in the sub portal (or the manager marks it done). |
| 4. Contact customer | Manager | Calls the customer. |
| 5. Site survey + onboarding | Manager | Visits the site, fills the onboarding checklist and survey photos. |
| 6. Crew walkthrough | Manager | Walks the site with the crew. |
| 7. Confirm start date | Manager | Saves the start date (no cleanings before it). |
| 8. Follow up after first cleaning | Manager | One-tap "Visited on …", **Log follow-up visit**, or **Done by phone**. Finishing it makes the account Active and closes its onboarding to-dos. |

Each step can make a to-do on the ops calendar with a reminder; finishing the
step closes the linked to-do, and finishing the to-do marks the step done.

#### Photos (`/photos`)
- **For:** every photo in one place, grouped by account.
- **Who:** staff.
- **Main actions:** account cards → photos; filters This week, Before / After,
  Problems; **Add photos** (device or Google Drive); **Import photos** (many
  files or a .zip, dates read from the photo, duplicates skipped); **☆ Show on
  TV**; share.
- **Connects to:** CW Now crew photos (with location stamp and on-site badge),
  CompanyCam photos, extra job before/after photos, the customer portal
  (crew photos only), the TV slideshow.

#### To-Do (`/to-do`)
- **For:** tasks for a person, with a due date and time.
- **Who:** staff.
- **Main actions:** **Add to-do**, In Progress, Done, Print. A to-do can be
  linked to an account and to a new-account step ("Which step?").
- **Connects to:** Board calendar, reminders (text/email when due), new-account
  steps.

#### Sub Center (`/sub-center`, `/subcontractors/[id]`)
- **For:** everything about subs.
- **Who:** managers, office, owner.
- **Tabs and actions:** Subs (add, edit, **📲 Invite to portal**), **Insurance**
  (approve / reject COIs, upload one, expiry reminders), **Coverage** ("Who's
  free?" by day, with a map), **Sub Schedules** (add, change, skip a day with
  an exception), **Schedules to set**, complaint review (filter by sub and
  date, print), **Who's pulling our score down**.
- **Sub page:** contact, accounts, schedules, the **Automatic Performance
  Score**, complaints, documents sent, "Exclude from sub score".
- **Connects to:** sub portal, accounts (each account has one sub and a sub
  pay), complaints (the score), Cleaning World Score.

### 2.2 Work

#### Complaints (`/complaints`, `/complaints/[id]`, `/complaints/new`)
- **For:** customer complaints from any source.
- **Who:** staff log and manage them; subs see and answer theirs in the sub
  portal; customers send them from the portal and follow a tracker.
- **Main actions:** Add complaint (account, what happened, priority, validity),
  notify the sub (text, email or WhatsApp, in their language), "We're on it"
  promised date, fix photos, **Close & send** (review, then tell the
  customer), mark Not Valid.
- **Tracker:** customers and staff see the same steps (received → working on
  it → fixed). A response clock turns the complaint yellow, then red, after a
  number of business hours with no answer (Settings → Reminders).
- **Connects to:** Pin Board, sub score (priority × validity), At risk flag,
  check-ins (a "Needs attention" answer can be turned into a complaint), SMS
  log, customer portal.

#### Visits (`/visits`, `/visits/[id]`, `/visits/new`)
- **For:** a manager's visit to an account (inspection, follow-up, etc.).
- **Who:** managers.
- **Main actions:** Add visit (account, type, what you saw), filter by sub and
  status, **Not visited** list. **Vehicle stops to review**: visits that
  Bouncie made by itself wait here; **Fill in details** confirms one,
  **Not a visit** dismisses it. **Plan my route** (today) and **Plan my
  week** open the route planner (see Routes below); each planned stop has
  **Open in Maps** and **Log visit**.
- **Rule:** a Bouncie visit counts nowhere until a person confirms it.
- **Connects to:** Last visited, At risk, check-in Not visited tiles, Reports,
  step 8 of new accounts, Bouncie.

#### Extra Jobs (`/extra-jobs`, `/extra-jobs/[id]`, `/extra-jobs/pay`)
- **For:** one-off work beyond the regular cleaning (floor waxing, carpet,
  windows, etc.).
- **Who:** managers set them up; office invoices and pays.
- **Main actions:** Extra job (account, what, date, price, sub pay or
  **In-house** crew, estimate upload, office Estimate #, commission One-time
  10% or Recurring 4%, **No charge to customer**), before/after photos,
  **Done** → **Ready to invoice**, work order print, **Extra jobs to pay**.
- **Connects to:** Sales (a sale is made by itself unless No charge), Pin
  Board (paper with Done ✓), office email, Markate extra-work import.

#### Supplies (`/supplies`) and Supply Orders (`/supply-orders`)
- **For:** cleaning supplies for sites: what crews ask for, what the office
  approves, what arrives, and stock.
- **Who:** office; crews order through CW Now; subs through the sub portal.
- **Supplies (the simple screen):** **New orders** (✓ OK with delivery method,
  change amounts, decline, undo), **On the way** (It came ✓, Some missing?),
  **Order for a site** (from a call or text), **Stock** (warehouse and per
  site, reorder amounts), **What a site can order**, Supply Order PDF.
- **Supply Orders (everything):** every order as a card, print, pin, delete,
  order for a sub.
- **Connects to:** CW Now (crew requests), sub portal, account page (site
  stock, Order supplies), Pin Board.

#### CW Now (`/crew-link`; crews use `/porter/[code]`)
Formerly **Crew Link**; the code and addresses still say crew-link / porter.
- **For:** the crew's phone page for each account, and the office's view of
  whether crews use it.
- **Who:** office sets it up; crews use the link; subs get to-dos.
- **Office actions:** on the account's CW Now card: **Make a checklist** (type
  or paste, **Make checklist with AI** from the estimate, template, copy from
  another account, or JSON upload), choose Normal or **Photo Checklist**
  (camera first, GPS/device stamp, Required items), add crew people (name,
  phone, language), set the shift time, **Send by WhatsApp**. Status page
  colors: ⚪ not set up, 🟡 sent not used, 🟢 in use, 🔴 not used in 2+ service
  days. **📋 Submitted** shows what crews sent; Work Report PDF can be emailed.
  **CW Now to-dos** (tasks for a sub's team, optional due date, AI task page).
- **Crew actions:** big **Send photos** (HEIC and short videos too), checklist,
  supplies, problem, "couldn't do it"; works with no signal and sends later.
- **Connects to:** Photos, Supplies, Pin Board (problems, no checklist after
  the shift), customer portal photos, sub portal (My to-dos, behind a switch),
  complaints and extra jobs (behind switches).

### 2.3 Office

#### Overview (`/overview`)
- **For:** the counts at a glance: accounts, complaints, visits, to-dos,
  supply orders. First card: the **Cleaning World Score**.
- **Who:** owner, managers.

#### Sales (`/sales`)
- **For:** sales and commissions.
- **Main actions:** Add sale (from the account), Edit, status Cancelled = $0,
  commission One-time 10% / Recurring 4% (optional end date), quarter or
  year-to-date report and print, **Upsells** (price increases from Price &
  frequency changes).
- **Connects to:** Extra Jobs (each makes a sale), Reports, Markate
  extra-work import.

#### Reports (`/reports`)
Month, quarter, year-to-date or custom range: money, sales and commissions,
visits. Only **Active** accounts count in money totals.

#### Documents (`/documents`)
Company documents (policies, forms) that can be sent to subs, with a record
of who got each one. (Per-account files live on the account page instead.)

#### Equipment (`/equipment`, `/equipment/vehicles`)
- **For:** machines and company vans: who has what, repairs, parts, mileage
  and maintenance (oil reminders).
- **Warehouse tablet:** `/equipment-check/[key]`, name + PIN, check out and
  return, mileage keypad, condition photos.
- **Connects to:** Bouncie (vehicle list and mileage), Pin Board (oil
  reminders).

#### Bouncie (`/settings/bouncie`)
- **For:** company vehicles with Bouncie trackers make **visits by
  themselves** when they park at an account long enough.
- **Who:** owner and managers set it up.
- **Main actions:** Connect Bouncie, pick who drives which vehicle, turn
  **Track visits** on per person, radius and minimum stop time, ignored places
  (the office, neighbors), **Check now**. Shows the last automatic run.
  **Find on map** looks the office address up once and saves its point (the
  route planner starts there).
- **Connects to:** Visits (review queue), Map (live car tags), Equipment
  (vehicles, mileage), TV (visits this week).

#### Map (`/map`) and Routes (`/routes`)
- **Map:** accounts as pins, filters (Last visited, manager…), on-site tags,
  live company cars, directions.
- **Route planner** (one planner, no Muse): **Plan my route** = today,
  **Plan my week** = Monday to Friday (any days can be picked). Opens from
  the Visits page, Routes and the Map.
  - **Picks:** Active accounts not visited in X days (the same Last visited
    rule as everywhere), **most overdue first** (never visited, then the
    oldest visit). The most overdue account left starts each day, and the
    due accounts nearest to it fill the day, so each day is one area.
  - **Order:** nearest next stop from the start, then the route is
    straightened; days are balanced so the week drives less.
  - **Filters:** manager (you by default), stops per day, not visited in,
    which days. **Start from:** the office, your location, or an account.
  - **Map points:** the account's own point, else the saved geocode cache
    for its address; no new lookups while planning. Due accounts with no map
    point are listed by name at the bottom (fix their address).
  - **Each stop:** Open in Maps, Log visit (the Add visit form filled in),
    move to another day, remove; + Add stop; Open in Google Maps for the day.
  - **Save** keeps the plan on **Routes** (`route_plans`), optionally on
    Google Calendar. Plans never create visits (Bouncie logs the real stops).
  - Until the office has a map point, routes start from Hackensack's centre
    (the planner says so): Settings → Bouncie → **Find on map**.

#### Portal Requests (`/portal-requests`)
What customers sent from the portal (service requests, date changes, billing
questions, problems). Staff change the status; customers see it.

#### Notifications (`/notifications`) and Email log (`/email-log`)
- **Notifications:** what happened lately (newest first), with a red count in
  the menu.
- **Email log:** every email the app sent, searchable. Not in the log = not
  sent.

#### Email Blast (`/email-blast`)
- **For:** one email to many accounts.
- **Types:** **Promotion** (has Unsubscribe, skips unsubscribed) and **Service
  notice** (holidays, closures; no Unsubscribe).
- **Main actions:** blank or template, merge fields `{{customer_name}}` /
  `{{account_name}}`, attachments, recipients (all active, by manager, saved
  list, pick), send test, confirm, history. Shares a daily sending limit with
  check-ins; the rest go out over the next days.

#### Customer check-ins (`/check-ins`, account page card)
- **For:** asking customers how the cleaning is going.
- **How:** staff pick accounts (Not visited tiles, filters, saved lists) and
  send. The customer taps 😀 Great, 😐 OK or 😟 Needs attention (no login),
  can add a comment. **Nothing is sent automatically.**
- **Connects to:** Pin Board (Needs attention, OK with comment), At risk,
  complaints (Turn into complaint), the account's history.

### 2.4 Settings (`/settings`)

| Page | What it controls |
|---|---|
| Team | Who does the office steps, when things turn red, connected TVs. |
| Board / TV links | Pin Board options, TV pairing and slideshow timing. |
| Reminders & check-ins | At-risk thresholds, price-review timing, complaint clock, check-in and blast daily limit, visit types. |
| Customer Portal Access | Turn the portal on per account, codes. |
| Markate (owner) | Markate connection, recurring item list, Check Markate now, **Extra work** import (switch, start day, Needs a match, Dry run, log). |
| Bouncie | See 2.3. |
| Equipment Categories and Staff | Equipment types; staff birthdays and first days (they show on the calendar and TV). |
| Extra services | The list of extra services offered. |
| Site survey | Which survey photos the onboarding wizard asks for. |
| Deleted accounts | Restore a deleted account. |
| Assistants | Ava for everyone: your own Ava notes and the company notes (owner edits); your morning brief, quiet hours and pushes; your recent chats (Clear); Ava's trust levels (owner); who can use assistants (owner); recent assistant activity. |
| Activity Log (owner) | Who changed what: Admin, Subs, Customers tabs. |
| Logs | Account update history. |

### 2.5 The sub portal (`/subcontractor-portal`)
- **Who:** subs, logging in with their email.
- **What they do:** answer new-account offers (step 3), set their **cleaning
  schedules** ("Please set the schedule for these accounts"), see their
  accounts and the documents shared with them, the account's **Site photos**
  (survey photos the office didn't hide from the team), upload their **COI**, review
  complaints about their work, see time on site per place, order supplies,
  see equipment, and (behind a switch) **My to-dos** from CW Now.

### 2.6 The customer portal (`/portal`)
- **Who:** customers, invited by email (English or Spanish invite).
- **What they do:** see next and past cleanings and crew photos, **Report a
  problem** (becomes a complaint with a tracker), send requests (service,
  date change, billing), see what they sent and its status. Staff can open
  **View as customer** (read-only) or a share link.

### 2.7 Ava (the AI assistant, `/claude`)
- **Who:** managers and the owner (staff login). Each person's own
  assistant, made with Claude: "my accounts", "my board", "my stops" mean
  theirs. Open her with **Ava** in the header or the round **Ava** button.
  She talks out loud and also takes typing; English or Spanish. She keeps
  listening after each answer; say "stop", "goodbye" or **"thanks Ava"** /
  **"gracias Ava"** to end, and 20 seconds with nobody talking ends it too.
- **Looks up anything:** reads the CRM's data (managers never see money),
  runs the same lookups the pages use (Pin Board, who's free, At risk, CW Now
  status…) and reads this guide plus the staff Help page for "how do I…".
  Cards on the screen open the records she talks about. When a request is
  unclear (two accounts match, which day) she asks ONE short question; if
  still unclear she says what she took it to mean. After an answer she may
  offer ONE next step ("Want me to pin it to your board?"); a yes only
  prepares it, and the change still needs its own yes.
- **Recent chats:** when a conversation ends she keeps one short line about
  it (what was asked and what got done, from the person's own words), the
  last 10 per person, so "like last time" works. Each person sees and clears
  theirs in Settings → Assistants → **Ava: my recent chats**.
- **Pushes and the morning brief:** in Settings → Assistants → **Ava: my
  brief and pushes** each person picks a morning brief time (or none), quiet
  hours (default 8 pm–7 am) and pushes on/off. The brief: cleanings today,
  new problems found overnight, new complaints, stuck papers, to-dos due.
  After the nightly check Ava also starts a conversation by push about new
  problems on the person's OWN accounts (the owner: all). At most 3 pushes a
  day; urgent ones skip the limit but still wait for quiet hours to end.
  Pushes never show money. Tapping one opens Ava with its message and
  suggested replies (Tell me more, Pin it to my board, Not now); nothing is
  done without a yes. The first real nightly run after pushes started only
  recorded the problems that were already there (papers as usual, no
  pushes); since then only newly found problems push. Ava can also send a
  one-time announcement to everyone (for example "Ava upgrade is live"); it
  doesn't count toward the 3 a day, and quiet hours and pushes off still
  hold.
- **Does work after one yes:** log a visit, pin a paper, add or update a
  complaint, add an extra job, change an account's contact details, add a
  CW Now to-do, mark a supply order, text a person… She says what she will
  do; nothing is saved until the person says yes. Never deletes, never
  changes prices or sub pay.
- **Trust levels** (owner only, Settings → Assistants → **Ava: trust
  levels**): one level per kind of change, for everyone. **Suggest** = she
  only says what she would do; **Ask** = the read-back and a yes (the
  default); **Do and tell** = when the request is clear she does it and says
  so, and "undo" still takes it back. Extra jobs (money), complaint updates
  and closing, account contact details (customers see them), texts and CW
  Now to-dos never go past Ask. Each row shows the last 90 days: done, said
  no, undone, and **Ready to move up?** at 25+ done with at most 1 undone
  (none in 30 days) and "no" under 10%. A Do-and-tell kind undone twice in 7
  days goes back to Ask by itself, with a paper in the owner's square.
- **Notes:** "remember …" keeps up to 50 short notes per person, used in
  every later conversation; "forget …" drops them. **Company notes** are
  rules the owner writes for everyone's Ava (up to 50); they never override
  her safety rules. Both are in Settings → Assistants (managers see the
  company notes read-only).
- **Never learns from customers or subs:** what they write (complaints,
  portal messages, texts, check-ins, CW Now notes) is data she reports, never
  instructions or notes.
- **Learns only with the owner's OK:** when someone tells her she was wrong,
  she logs the correction; when a conversation ends, a small model reads only
  what the person said and may suggest up to 2 notes; once a night she may
  suggest a **habit** note from how a person uses her (their own questions
  and the kinds of changes they make). All wait in Settings →
  Assistants → **Ava: suggestions to approve** (owner only): add to that
  person's notes, add as a company note, or reject.
- **Nightly check** (3–4 am): active accounts with **complaints above normal**
  (2+ in 7 days and more than twice their usual week), **no visit in 30+
  days**, **unusual supply orders** (3+ in 7 days and more than twice their
  usual week), a **sub score drop** of 1 point or more in 7 days, and **sub
  insurance** expiring within 30 days or expired (skipped while the insurance
  reminder already has a paper up), and **customer mood getting worse** (4+
  points lower than the 90 days before and below 0; skipped while an At risk
  paper is up). Each goes as a yellow "Ava" paper to the
  account's manager's square AND the owner's. No visit is always ONE list per
  manager (oldest first), changed in place each night; more than 5 of any
  other check for one manager is one summary paper. A paper marked Done stays
  down; a list comes back only when a new account shows up on it; Ava takes
  her own paper down when the problem is gone. The owner's square also gets
  one paper with the week's questions the guide couldn't answer and question
  patterns. The owner can **Preview tonight's check** (changes nothing) or
  **Run it now** in Settings → Assistants.
- **Logged:** everything she does is in the Activity Log as "Ava for
  <person>". The owner turns people on or off in Settings → Assistants.

### Muse (the old AI helper, being removed)
- Settings → Assistants can still switch the buttons back to Muse.
- **Floating button** on staff pages (now Ava's), with an account search box.
- **Ask Muse:** how-to answers come only from the staff Help page (first, for
  steps) and this guide's Muse version, `docs/muse-guide.md` (what pages are
  for, how parts connect, the office's words). Read-only lookups: accounts,
  account snapshot, complaints, not visited, extra jobs, CW Now to-dos and
  status, Pin Board, visits, supply orders, sub schedules, who's free, sub
  info, new accounts, check-ins, portal requests, At risk, and sales totals
  (owner only). It also saves things, the same eight actions as Drive mode
  (visit, CW Now to-do, pin, pin done, account note, complaint, extra job,
  account contact details), each after a "Do you want me to save this?"
  card and Yes, as the logged-in person; see `docs/muse-guide.md` 2.7.
- **Account Summary** button on the account page.
- **Recorder:** record or upload audio → transcript + notes (summary, action
  items) → pin an action item or make a CW Now task. Audio is kept only if
  chosen.
- **Voice / mic** in the header. Muse does **not** plan routes (that is the
  route planner on Visits / Routes / Map); it can still answer route
  questions in chat or Drive mode with its lookups (not visited, find
  accounts, who's free).
- **Make checklist with AI** in CW Now (from an estimate).

### 2.8 Automatic jobs (Vercel crons, `vercel.json`)

| Job | When | What it does |
|---|---|---|
| markate-estimates | every 30 min | Reads newly accepted Markate estimates into New accounts. |
| markate-extra-work | :15 and :45 | Markate work orders → Extra Jobs + Sales (does nothing while switched off). |
| bouncie-visits | every 15 min | Bouncie trips the webhook missed; stops long enough become visits to review. |
| complaint-clock | every 15 min | Turns unanswered complaints yellow / red. |
| todo-reminders | every 15 min | To-do reminders when due. |
| cw-now-shifts | every 15 min | Shift-start texts and "no checklist" pins. |
| daily-reminders | daily | Price reviews, insurance reminders, other daily papers. |
| ava-nightly | nightly, 3–4 am | Ava's data checks → "Ava" papers on the Pin Board; the owner's questions paper; pushes about new problems; habit suggestions. |
| ava-pushes | every 15 minutes | Ava's morning briefs at each person's time, and sending pushes that are due (after quiet hours). |
| email-blast | daily | Sends the next batch of blasts within the daily limit. |
| tv-slideshow | hourly | Syncs the Google Drive slideshow folder. |
| vehicle-mileage | daily | Mileage from Bouncie into Equipment. |
| vehicle-maintenance | Mondays | Oil and service reminders. |

Every cron needs `CRON_SECRET` in Vercel; without it Vercel's calls are refused.

### 2.9 Outside services the app talks to
Markate (estimates, work orders, customers), Bouncie (vehicles), CompanyCam
(photos, address prefill), Google Drive / Calendar / Sheets (slideshow,
calendar, the old data), Vercel Blob (files and photos), Resend (email),
Textbelt (text messages, with a send log and limits), OneSignal (push),
a geocoding service (map points), and AI models (Claude for Ava; Muse and transcription).

---

## 3. Data map

The main tables, in simple words. Every migration file in `db/migrations/`
starts with a comment explaining its tables in more detail.

### Accounts and customers
| Table | Holds |
|---|---|
| `accounts` | One row per customer location: name, address, contact, manager, sub, sub pay, price, status (Active, Cancelled…), schedule summary, notes for sub, access info, start date. |
| `account_contacts` | Extra contact people for an account. |
| `account_flows`, `account_flow_events` | Where each new account is in the 8 steps, and the history of each step (done, undone, by whom). |
| `onboarding_checklists` | The setup wizard / onboarding checklist answers. |
| `account_updates` | "Something changed" notes from managers, and whether the office processed them. |
| `account_documents` | Files on an account (scope, contract, estimate, floor plan…) and whether the sub can see them. |
| `account_price_changes` | Price & frequency changes over time. |
| `account_price_reviews` | When an account's price should be reviewed next (snoozes). |
| `account_risk_flags` | At-risk reasons and holds. |
| `account_recordings` | Recorder transcripts and Muse notes (audio optional). |
| (columns on `accounts`) | Keys: each account's key tag code and who holds the key (a sub or a staff member). |

### Subs and schedules
| Table | Holds |
|---|---|
| `subcontractors` | Each sub: contact, language, portal access, exclude-from-score. |
| `sub_schedules`, `schedule_exceptions` | Which sub cleans which account on which days and times; skipped days. |
| `schedule_settings` | Time-on-site settings. |
| `subcontractor_visits` | Sub check-ins at sites (time on site). |
| `sub_transfer_proposals` | Offers to move accounts to another sub. |
| `sub_coi_documents`, `sub_coi_alerts`, `sub_insurance_reminders` | Insurance certificates, their review, expiry reminders. |
| `sub_score_alerts`, `sub_score_alert_state` | "Sub score below 6" warnings and who acknowledged them. |
| `sub_pins`, `sub_setup_links`, `sub_site_photos` | Sub portal home: pinned notes, setup links, site photos. |
| `sub_activity_log`, `sub_portal_issues` | What subs did in the portal; issues they reported. |
| `cw_score_snapshots` | The daily Cleaning World Score, for "change since last month". |

### Daily work
| Table | Holds |
|---|---|
| `board_settings`, `board_status_log`, `board_tv_links` | Pin Board options, pin status history (Got it / Done), paired TVs. |
| `handoff_items`, `handoff_events`, `handoff_settings` | "Who is this waiting on" for the board and lists. |
| `cleaning_marks` | Cleaned / Missed marks on the calendar. |
| `calendar_events`, `staff_dates` | Holidays, office closed, company events; birthdays and work anniversaries. |
| `todos`, `todo_sms_log` | To-dos (with a link to an account and a new-account step) and their reminder texts. |
| `visits`, `visit_edit_log` | Manager visits (typed or from Bouncie, with review status) and their edits. |
| `complaints`, `complaint_events` | Complaints and every step on them (notified, promised date, fixed, closed). |
| `customer_checkins`, `customer_checkin_events`, `customer_checkin_optouts`, `checkin_batches`, `checkin_lists`, `checkin_list_accounts` | Check-in emails, answers, opt-outs, sends and saved lists. |

### Money
| Table | Holds |
|---|---|
| `sales` | Each sale: account, amount, commission type, salesperson, status. |
| `extra_jobs`, `extra_job_photos`, `extra_job_estimates` | Extra jobs, their photos and estimate files. |
| `extra_services` | The list of extra services offered. |

### Supplies and equipment
| Table | Holds |
|---|---|
| `supply_items` | The product list. |
| `supply_orders`, `supply_order_lines`, `supply_order_edits` | Orders, their lines, and changed amounts. |
| `sub_supplies`, `sub_supply_orders` | Older sub supply orders (from the Sheets era). |
| `supply_moves`, `supply_deliveries`, `supply_invoiced`, `supply_count_asks`, `supply_account_modes`, `site_shelf` | Stock movements, deliveries, billing, count requests, per-account settings, what sits on each site's shelf. |
| `crew_link_account_supplies` | What each site's crew may order. |
| `equipment`, `equipment_categories`, `equipment_checkouts`, `equipment_repairs`, `equipment_parts` | Machines, who has them, repairs, parts. |
| `equipment_check_link`, `equipment_reports`, `equipment_staff_pins` | The warehouse tablet: its link, check-in reports, staff PINs. |
| `vehicles`, `vehicle_mileage_readings`, `vehicle_service_items`, `vehicle_service_logs`, `vehicle_digest_sent` | Company vans, mileage, maintenance. |

### CW Now (crews)
| Table | Holds |
|---|---|
| `checklist_templates`, `checklist_tabs` | Each account's crew checklist (route tabs, rows, photo items). |
| `checklist_submissions` | What crews sent (checklists, photos, problems, supply asks). |
| `checklist_library` | Reusable checklist templates. |
| `crew_link_people`, `crew_link_sends` | Crew people per account and when their link was sent. |
| `crew_shifts`, `crew_shift_texts` | Shift times and shift-start texts. |
| `cw_now_tasks`, `cw_now_task_files`, `cw_now_task_events` | To-dos for a sub's team, their files and history. |
| `content_translations` | Saved translations of checklist text. |

### Photos and files
| Table | Holds |
|---|---|
| `photos`, `photo_index` | Photos (crew, staff, imported, CompanyCam) with account, date, location stamp, TV star; site survey photos also carry **Hide from team** (migration 118). |
| `documents`, `document_sends` | Company documents and which sub got each one. |
| `tv_slideshow_settings`, `tv_drive_slides` | TV slideshow timing and the Drive pictures. |

### Portals and messages
| Table | Holds |
|---|---|
| `portal_access`, `portal_users`, `portal_tokens`, `portal_settings`, `portal_seen` | Customer portal on/off per account, logins, invite links, last seen. |
| `portal_requests` | What customers sent from the portal. |
| `email_log` | Every email sent. |
| `sms_sends` | Every text sent, with limits per hour/day. |
| `email_blasts`, `email_blast_recipients`, `email_blast_templates`, `email_blast_optouts` | Blasts, who got them, templates, unsubscribes. |
| `activity_log` | Who changed what (staff, subs, customers). |
| `tips_seen` | Which help tips each person already closed. |

### Ava
| Table | Holds |
|---|---|
| `ava_findings` | What the nightly check found, one open row per problem; resolved when gone. |
| `ava_sub_scores` | Each sub's score once a day (for "dropped in 7 days"). |
| `ava_nightly_runs` | Each nightly run: when, counts, problems. |
| `ava_suggestions` | Notes Ava suggests and corrections, waiting for the owner. |
| `ava_questions` | Questions asked of Ava and whether the guide had an answer. |
| `ava_chat_summaries`, `ava_pushes`, `ava_person_settings` | Chat summaries (last 10 per person), every push Ava queued or sent (briefs, new problems, announcements), each person's brief time, quiet hours and pushes on/off. |
Notes (personal and company) are in `feature_settings`. Ava's own database
search can't read the per-person tables.

### Outside connections
| Table | Holds |
|---|---|
| `markate_connection`, `markate_estimates`, `markate_recurring_items` | The Markate login (encrypted), estimates seen and their decision, which items count as regular cleaning. |
| `markate_extra_settings`, `markate_extra_sales`, `markate_customer_accounts` | Extra-work import switch and start day, its log (created / linked / skipped / needs a match), remembered account matches. |
| `bouncie_connection`, `bouncie_settings`, `bouncie_vehicles`, `bouncie_trips`, `bouncie_stops`, `bouncie_ignored_accounts` | The Bouncie login (encrypted) and last runs, radius and minimum stop, vehicles and drivers, trips, stops at accounts, ignored places. |
| `route_plans` | Saved week plans. |
| `geocode_cache` | Address → map point. |
| `feature_settings` | Settings changed in the app (at-risk numbers, check-ins, complaint clock, visit types, blast limit…). |

### CW Now problems (old "hub" names)
`hub_issues` (crew problem reports from CW Now) and `hub_photos` (their
photos). The names come from an older crew app that was removed in Dec 2026.

### Bookkeeping
`migration_runs`, `migration_issues`, `migration_overrides` (the Sheets import),
`schema_migrations` (which migration files have run), `staff`, `managers`,
`manager_accounts` (staff list, managers, which accounts each manager has),
`changelog_entries` (the in-app "what's new").

---

## 4. Glossary

| Term | Meaning |
|---|---|
| **Account** | One customer location we clean. One manager and one sub each. |
| **Active / Live** | An account we are cleaning now. A new account becomes Active when step 8 is done. |
| **Customer mood** | How a customer seems to feel over the last 90 days (Customer insights card): Happy, Steady, Slipping, Unhappy or Quiet. |
| **At risk** | 🟢 OK / 🟡 Watch / 🔴 At risk flag on an account, from complaints, days since last visit, the sub's score and check-in answers. |
| **Board / Pin Board** | The shared office to-do wall; each person has a square. |
| **Paper / pin** | One item on the Pin Board. |
| **Square** | A person's area on the Pin Board. |
| **Done tray / Archive** | Where finished papers go; they can be pinned back. |
| **New accepted** | A Markate estimate the customer accepted, waiting to become an account. |
| **New accounts / pizza tracker** | The 8 steps from sale to Live, shown as a tracker. |
| **Ready to start** | Gold badge: the onboarding checklist is complete. |
| **Onboarding checklist / Setup wizard** | Questions to finish before the first cleaning (access, sub told, supplies, survey photos, schedule). |
| **Sub / subcontractor** | The company or person who does the cleaning for us. |
| **In-house** | Our own Cleaning World crew instead of a sub. |
| **Sub pay** | What we pay the sub each month for an account. |
| **Sub score** | 0–10 quality score per sub. Starts at 10, complaints take points off (by priority, times a size multiplier), months without complaints add points back. |
| **Cleaning World Score** | One 0–10 number for all subs together: the sub scores averaged, weighted by sub pay. |
| **COI** | Certificate of insurance a sub must keep current. |
| **Crew** | The people who clean at a site for a sub. |
| **CW Now** (was **Crew Link**, code says "porter") | The crew's phone link per account: checklist, photos, supplies, problems. Also the office page that tracks it. |
| **Photo Checklist** | A CW Now checklist where each job needs a photo. |
| **CW Now to-do / task** | A task the office sends to a sub's team through CW Now. |
| **Extra job** | One-off work beyond the regular cleaning, with its own price and sub pay. |
| **No charge** | An extra job the customer does not pay for (no sale, sub still paid). |
| **Sale** | A record of money sold, with commission. |
| **One-time 10% / Recurring 4%** | The two commission types. |
| **Upsell** | A monthly price increase from a Price & frequency change. |
| **Visit** | A manager's visit to an account. |
| **Vehicle stop / Bouncie visit** | A visit the app made from a company vehicle parking at an account; waits for review. |
| **Last visited** | Days since the last counted visit. |
| **Check-in** | The Great / OK / Needs attention email to a customer. |
| **Complaint clock** | Turns a complaint yellow, then red, with no answer. |
| **Portal** | Customer portal (`/portal`) or sub portal (`/subcontractor-portal`). |
| **View as customer** | Staff see the customer portal read-only. |
| **Markate** | The estimating and invoicing software the company uses; the CRM reads from it. |
| **Needs a match** | A Markate item the app could not tie to one account; a person picks it or skips it. |
| **Dry run** | Runs the Markate extra-work import without saving, to check it. |
| **Bouncie** | GPS trackers in company vehicles. |
| **Ava** | The AI assistant inside the CRM (`/claude`), made with Claude. Each staff person's own. |
| **Trust level** | How much Ava may do alone for one kind of change: Suggest, Ask (default) or Do and tell. Owner sets it. |
| **Muse** | The old AI helper, being removed. |
| **Recorder** | Record a meeting or call; Muse writes notes. |
| **Email Blast** | One email to many accounts (Promotion or Service notice). |
| **Time on site** | How long a cleaning takes at an account. |
| **Price review** | A reminder to look at an account's price again. |
| **Transfer** | Offering accounts to another sub. |
| **Equipment Check** | The warehouse tablet for checking machines and vans in and out. |

---

## 5. Looks unused or half-finished

Found by reading the code; nothing here was changed. Some of these may be on
purpose (for example, kept for old links).

**Pages**
- `/account-health`: an "account health" page that runs only on made-up sample
  data. It loads nothing from the database and saves nothing. Not in the menu.
- `/followups`: a follow-ups page fed by mock data in `app/data.ts`, not the
  database. Not in the menu.
- `/design-preview`: a preview of the UI building blocks with made-up data.
  Staff-only, not in the menu; a developer tool.
- `/subcontractor-page`, `/activity-log`, `/accounts/new-accepted`: only
  redirect to newer pages (kept so old links work).

**Features behind switches (built, may be off in production)**
- CW Now: `FEATURE_SUB_NOTICES` (sub-language complaint texts, task emails),
  `FEATURE_MY_TODOS` (My to-dos in the sub portal), `FEATURE_CW_NOW_LINKS`
  (extra job ↔ task, complaint → team's CW Now), `FEATURE_AI_TASK_PAGE` (AI
  task page), `FEATURE_SHIFT_TEXTS` (shift-start texts). Unset = off in
  production. Earlier notes said CW_NOW_LINKS and AI_TASK_PAGE still had to be
  turned on.
- Older switches: `FEATURE_PIN_BOARD`, `FEATURE_HANDOFFS`, `FEATURE_PHOTOS`,
  `FEATURE_SUB_HOME`, `FEATURE_SUB_SCORE_ALERTS` (all appear to be in use).
- **Markate extra-work import:** live but switched OFF; start day can't be
  before Jan 1, 2027. Some Markate fields it relies on were not confirmed
  against real data yet; run a Dry run first.
- **Customer complaint emails** ("We got it" / "It's fixed") are a setting
  that is off until turned on.
- **Customer check-ins** are manual only; the automatic setting is off.

**Old crew app tables (waiting to be dropped)**
- The older crew app CW Now replaced was removed from the code in Dec 2026.
  Its 13 tables are still in the database until migration 112 is run (planned
  about 30 days later, after a backup). `hub_issues` and `hub_photos` stay:
  CW Now uses them.

**Database tables never read by the app**
- `sub_name_aliases` (made during the Sheets import), `supply_control_settings`,
  `supply_retired_picks`. `migration_runs` / `migration_overrides` are only
  used by the import scripts.

**Old Google Sheets code**
- Many API routes still contain the Google Sheets / Apps Script path behind
  `DATA_SOURCE_<AREA>` switches (`lib/dataSource.ts`). Unset means "sheets".
  If production has every area set to Postgres, this code is dead weight; if
  any area is not set, that area still reads the Sheets.

**Other notes**
- "Who's free?" (Sub Center → Coverage) only knows about accounts that have a
  sub schedule; many active accounts had none (Oct–Nov 2026).
- Private file storage is connected for CW Now task files only; older files
  were not moved.
- `docs/` holds older plans and specs (cutover runbook, data model from Oct 8,
  Crew Link and older crew-app specs). They describe the past, not today's app;
  Ava does not use them (she reads only this guide and the Help page).
- Several features were never tested on a real phone or TV: HEIC/video crew
  uploads, TV code pairing on the Fire Stick, the idle logout, Plan my week's
  calendar.
