# Cleaning World CRM: guide for Muse

What the CRM is for, who uses each part, what each page does, and the words
the office uses. Ask Muse (lib/askMuse.ts) reads this file to explain the app.
For step-by-step "how do I…" answers, the staff Help page
(lib/helpContent.ts) comes first.

Made Dec 8, 2026 from sections 1, 2 and 4 of docs/crm-guide.md (the data map
and the "unused" list are left out). Keep the two in step when a page changes.

No secrets, keys, passwords or real customer data are in this file.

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
switches.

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
floating **Muse** button (the AI helper) is on most staff pages.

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
  and missed checklists, vehicle oil reminders, "Fill in sub pay" papers from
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
  at-risk card, customer check-ins, CW Now card, photos, recordings, Muse
  **Summary**, portal access and **View as customer**, buttons to add a visit,
  complaint, sale, extra job, to-do or update (they return to the account).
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
| Activity Log (owner) | Who changed what: Admin, Subs, Customers tabs. |
| Logs | Account update history. |

### 2.5 The sub portal (`/subcontractor-portal`)
- **Who:** subs, logging in with their email.
- **What they do:** answer new-account offers (step 3), set their **cleaning
  schedules** ("Please set the schedule for these accounts"), see their
  accounts and the documents shared with them, upload their **COI**, review
  complaints about their work, see time on site per place, order supplies,
  see equipment, and (behind a switch) **My to-dos** from CW Now.

### 2.6 The customer portal (`/portal`)
- **Who:** customers, invited by email (English or Spanish invite).
- **What they do:** see next and past cleanings and crew photos, **Report a
  problem** (becomes a complaint with a tracker), send requests (service,
  date change, billing), see what they sent and its status. Staff can open
  **View as customer** (read-only) or a share link.

### 2.7 Muse (the AI helper)
- **Floating Muse button** on staff pages, with an account search box.
- **Ask Muse:** how-to answers come only from the staff Help page (first, for
  steps) and this guide's Muse version, `docs/muse-guide.md` (what pages are
  for, how parts connect, the office's words). Read-only lookups: accounts,
  account snapshot, complaints, not visited, extra jobs, CW Now to-dos and
  status, Pin Board, visits, supply orders, sub schedules, who's free, sub
  info, new accounts, check-ins, portal requests, At risk, and sales totals
  (owner only).
  - **Ask Muse can also save things**, the same eight actions as Drive mode
    (listed below), as the person who is logged in. Muse shows a card
    **"Do you want me to save this?"** with exactly what will be saved and
    who gets a text. **Yes, save it** saves it; **No** drops it. Then the card
    says what was done, or why it didn't work. **Undo** puts it back when that
    action can be undone. With **Read replies aloud** on, the card is read out
    too.
  - It can also open a page.
  - Same on/off as voice: **Settings → Assistants**. The owner is always on.
    Every save is in the Activity Log as "Ask Muse for <person>".
- **Account Summary** button on the account page.
- **Recorder:** record or upload audio → transcript + notes (summary, action
  items) → pin an action item or make a CW Now task. Audio is kept only if
  chosen.
- **Voice / mic** in the header. Muse does **not** plan routes (that is the
  route planner on Visits / Routes / Map); it can still answer route
  questions in chat or Drive mode with its lookups (not visited, find
  accounts, who's free).
- **Drive mode** (`/drive`, the **🎙 Drive** button in the header): hands-free
  Muse for driving. Tap the big mic once; Muse listens, answers out loud and
  listens again. Say **"stop"** / **"para"** to end. Keep the screen open (the
  phone stops the mic when it locks or another app opens).
  - **Questions:** the same lookups as Ask Muse, answered in one to three
    short sentences, in English or Spanish.
  - **Eight things it can do** (the same in Ask Muse and the outside Muse
    voice agent):
    - **Log a visit**: account, what you saw, visit type and date (today if
      not said). Saved like the Visits form, with you as the manager.
    - **CW Now to-do**: account, what needs doing, due date if said. Goes to
      the account's sub; their team gets a text (and an email when sub
      notices are on). The read-back says so.
    - **Pin a paper**: the words, whose square (yours if not said, "office",
      or a manager's name), the account if said. That manager gets a text
      when it is not your own square; the read-back says so.
    - **Mark a paper done**: by the account or words on it. Extra jobs and
      CW Now to-dos are finished on their own page.
    - **Note in an account's Updates**: never an email.
    - **Complaint**: account, the problem, priority (Medium if not said).
      Saved like the New complaint form, assigned to the account's manager;
      the office gets the usual email. **Muse always asks before texting:**
      the read-back says "This sends <sub> a text and an email". Say yes to
      save and send, or **"no text"** to save it without telling the sub (use
      **Notify sub** on the complaint later). Can't be undone by voice: close
      it on the complaint page.
    - **Extra job**: account, what the job is, the customer price (or **"no
      charge"**), the sub (the account's own sub if not said) with the sub
      pay, or **in-house** (our own crew), date (today if not said), who sold
      it (you if not said), how it came in (call if not said). It makes the
      Sale and the 10% one-time commission and emails the office, like the
      Extra Jobs form. The read-back says every amount. Undo cancels the job
      and its Sale (never deletes) while it is still on Set up.
    - **Account details**: ONLY contact name, phone, email, alarm code, or
      access notes (a gate code is added to the access notes). The read-back
      says the old and the new value. Never the price, sub pay, status or
      sub. Undo puts the old value back if nobody changed it since.
  - **Read-back and yes:** before anything is saved, Muse reads it back
    (the account and what will happen). Only **"yes / sí / dale / hazlo"**
    does it, within 5 minutes; anything else drops it. If an account name
    matches more than one, Muse asks which one first.
  - **"Undo that" / "deshaz eso"** takes back your last one within 24 hours:
    the visit stops counting ("Not a visit"), the to-do is cancelled, the
    paper comes down, the done paper is pinned back, the note is hidden
    (needs database update 114; until then a voice note can't be undone).
    If someone changed it since, Muse says to undo it on the page.
  - Anything else (deletes, an account's price / sub pay / status / sub,
    statuses, customer messages): "I can't do that by voice yet."
  - The owner turns each person on or off in **Settings → Assistants** (the
    owner is always on in Drive mode and Ask Muse). Every action is in the
    Activity Log as "Muse (drive) for <person>". Hourly limits per person:
    30 saves, 10 that text someone (complaints and CW Now to-dos count
    here).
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
a geocoding service (map points), and AI models for Muse and transcription.

---

## 3. Glossary

| Term | Meaning |
|---|---|
| **Account** | One customer location we clean. One manager and one sub each. |
| **Active / Live** | An account we are cleaning now. A new account becomes Active when step 8 is done. |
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
| **Muse** | The AI helper inside the CRM. |
| **Recorder** | Record a meeting or call; Muse writes notes. |
| **Email Blast** | One email to many accounts (Promotion or Service notice). |
| **Time on site** | How long a cleaning takes at an account. |
| **Price review** | A reminder to look at an account's price again. |
| **Transfer** | Offering accounts to another sub. |
| **Equipment Check** | The warehouse tablet for checking machines and vans in and out. |
