# Voice actions: plan

Status (Dec 8, 2026):
- **Step 1 built** (f56c4a8): the core, reads, read-back + confirm, undo, the Settings switch, migration 113 (on production).
- **Drive mode built** (f2765a8): `/drive`, hands-free Muse inside the CRM with the person's own login. The outside Muse agent is dropped: Muse lives in the CRM. `/api/muse/actions` stays as it is.
- **Step 2 built** (not committed yet): the five writes below, in `lib/assistant/writes.ts`, usable from Drive mode and `/api/muse/actions`. Migration **114** (hidden mark on account updates) is written, **not run**.

The rest of this file is the original plan; section 6a records what step 2 actually does.

Goal: an assistant can do everyday CRM work by voice, hands free, safely. Two assistants share **one** set of actions:

- **Muse voice**: Andres's voice agent outside the app. It already calls `/api/muse/cw-now-tasks`.
- **Claude connector**: a remote MCP server on the CRM that Claude (claude.ai, the desktop app or the phone app) can call.

Ask Muse (the chat panel inside the CRM) also moves onto the same actions, so the three never drift apart.

---

## 1. What exists today

### 1a. Muse voice bridge: `app/api/muse/cw-now-tasks/route.ts`

- **What it does**: CW Now to-dos only.
  - `GET ?action=list`: to-dos, filtered by sub, account, status or dates. A sub's private link is never returned.
  - `GET ?action=subs`: the subs.
  - `GET ?action=resolve&accountName=`: finds one account by name. If more than one matches, it answers 409 with up to 10 matches, so Muse asks which one instead of guessing.
  - `POST {action:"create"}`: adds a to-do as "Muse (voice)". The sub is told (`deliverNewTask`), exactly as when the office saves one.
  - `POST {action:"cancel", confirm:true}`: voice "delete". The to-do is cancelled, never deleted, and only with `confirm: true`.
- **Security**
  - `proxy.ts` lets `/api/muse` through with no login. The route checks its own key: `Authorization: Bearer <MUSE_API_TOKEN>`, compared with `timingSafeEqual`.
  - With no token, or one shorter than 32 characters, every call is refused (401). Removing the token in Vercel turns it off.
  - At most 20 creates an hour, counted in the database (429).
  - Every create and cancel writes one log line in Vercel (time, action, task id, account id; no task text, no key).
  - Not written to the Activity Log. The token is not tied to a person: whoever holds it can act.

### 1b. Ask Muse's 4 actions: `app/api/ask-muse/route.ts` and `app/components/ask-muse.tsx`

- **What they are**
  - `open`: opens a page from a fixed list.
  - `note`: adds a note to an account's Updates; no email.
  - `pin`: puts a paper on the Pin Board. The square's manager gets a text, as with any pin.
  - `cwnow`: opens the CW Now to-do form filled in; the person sends it there.
- **How they're made safe**
  - Muse never acts. It may **offer** one action.
  - The server checks it (`checkAction`): a real page, a real account, words present. Anything else is dropped.
  - The panel shows a card; nothing happens until the person taps **Yes**.
  - The save then goes through the normal staff APIs (`/api/board`, `/api/account-updates`) with the person's own login, so the normal checks and logs apply.
  - The system prompt forbids deletes, money, status changes, texts and emails.
  - The read-only lookups (18, in `lib/pg/ask-muse.ts`) are SELECT only and follow the app's permissions: money is owner only. The only write is caching a geocoded place.
- **Security**: a staff login (the session cookie). Managers and the owner can use it.

### 1c. What's missing for voice

- There's no spoken read-back step on the server. Today the bridge trusts the agent to confirm, and Ask Muse relies on a button.
- There's no Activity Log entry with the assistant's name, and no undo.
- The actions live in three places: the bridge, Ask Muse's `checkAction` and the staff routes.
- There's no on/off switch except deleting the env var.

---

## 2. One shared set of actions

New folder `lib/assistant/` (server only). Each action is one entry in a registry:

```
name            "log_visit"
kind            "read" | "write" | "send"
input           Zod schema (the same schema becomes the MCP tool schema)
prepare(input)  checks everything, finds the account/sub, and returns a DRAFT: what will happen, in one spoken sentence
commit(draft)   does it, by calling the SAME lib functions the staff routes use (never a copy)
undo(record)    puts it back (see section 3c)
speak(result)   short spoken answer (section 5)
```

Callers are thin adapters over the registry:

| Caller | Route | Login |
|---|---|---|
| Muse voice | `/api/muse/actions` (the old `cw-now-tasks` route kept as a wrapper) | Bearer key |
| Claude connector | `/api/mcp` | OAuth (section 4) |
| Ask Muse panel | `/api/ask-muse` (card + Yes button, as now) | staff session |

### 2a. First write actions

| Action | Kind | Calls (existing) | Notes |
|---|---|---|---|
| `log_visit` {account, date?, type?, condition?, notes, followUp?} | write | `addVisit` (lib/pg/visits.ts) | `completedBy` = the owner's name. Default date: today. Default type: the usual manager visit. |
| `create_complaint` {account, issue, priority?, reportedBy?} | write + send | `appendComplaint` + the create path in `/api/complaints` | **Creating a complaint today emails the office and tells the sub (text/email) automatically.** The read-back must say so: "…and Grace Cleaning gets a text." Option `tellSub: false` to save without telling the sub. No customer message is sent on create. |
| `create_extra_job` {account, description, date} | write | — | An extra job needs a customer price and sub pay, which is **money**, so voice does not set them. Voice makes a **Pin Board paper "Extra job to set up"** with a link to the Extra Job form filled in (account, description, date). The office adds price and pay and saves. Same idea as Ask Muse's `cwnow`. |
| `add_cw_now_task` {account, sub?, task, dueDate, dueTime?, urgent?} | write + send | `createTask` + `deliverNewTask` | As the bridge does now. The sub is told; the read-back says so. Keeps the 20/hour limit. |
| `pin` {text, account?, square?} | write + send | `/api/board` pin logic (`lib/pg/board`) | The square's manager gets a text (existing rule); the read-back says who. |
| `pin_done` {paper} | write | `finishPaper` (+ `finishToDoOfPin`, `afterToDoDone`, as the board does) | Same refusals as the board: extra jobs and CW Now to-dos are finished on their own page. Muse says so instead. |
| `add_account_update` {account, text, type?} | write | `addAccountUpdate` | `notifyEmail` always empty: no email. |
| `text_sub` {sub, message} | send | `sendSms` (lib/sms.ts) with `smsLimitHit` and `recordSmsSend` | **Read-back of the exact words is required**, plus the sub's name and the phone number's last 4 digits. Sanitized like every app text. Falls under the 30/hour and 150/day limits. Subs only, never a customer number. |

Finding things by name (account, sub, paper) is one shared helper, the same rule as `resolve` today. If more than one matches, the assistant asks; it never guesses. A single match is read back by its full name.

### 2b. Read actions

All 18 Ask Muse lookups become read actions as they are (`find_accounts`, `account_snapshot`, `open_complaints`, `not_visited`, `extra_jobs`, `cw_now_open`, `pin_board`, `sales_totals` (owner), `visits`, `supply_orders`, `sub_schedule`, `whos_free` (with `near`), `sub_info`, `cw_now_status`, `new_accounts`, `checkins`, `portal_requests`, `at_risk`), plus the bridge's `list` / `subs` / `resolve`. Reads need no read-back. `runLookup` stays the one place they live.

### 2c. Never offered (refused by the registry, whatever the assistant asks)

- Money: prices, sub pay, commission, sales.
- Deleting anything.
- Status changes on existing records: complaint status, account status, closing a complaint, extra job Done or Cancel. The one exception is **undo of the assistant's own action** (3c).
- Any message to a customer: email, text, portal, check-ins, Email Blast.
- Settings, logins, staff, the private links of subs or customers.

---

## 3. Safety design

### 3a. Read-back and "yes", enforced on the server

Two steps for every write or send. The server enforces this, not the assistant:

1. `prepare` saves a **pending action** and returns `{ actionId, say: "Log a visit at Acme Plaza for today: floors look good, no follow-up. Say yes to save." }`.
2. Only a separate `confirm {actionId}` call runs `commit`.
   - A pending action **expires in 5 minutes** and is used once.
   - Confirming an expired or already-done one refuses and says why.
   - `text_sub` read-back includes the exact message text; a changed message means a new prepare.

New table (a later migration, not now) `assistant_actions`:

```
id, assistant ('muse-voice' | 'claude' | 'ask-muse'), actor_name, action, input jsonb,
say text, status ('pending' | 'done' | 'failed' | 'expired' | 'undone'),
result_type, result_id, created_at, confirmed_at, undone_at, undo_until
```

It's also the record undo reads, and a history page can be built on it later.

### 3b. Activity Log

- Every commit and undo writes `logActivity`, with:
  - `actorName`: "Muse (voice) for Andres" or "Claude for Andres"
  - `actorRole`: a new role `assistant`, shown in the **Admin** tab
  - `entityType` / `entityId`: the record made
  - `accountId` / `subId`: so the tab filters work
  - `detail`: the read-back sentence
- `ActivityActorRole` gets `"assistant"`; `sourceOfRole` maps it to admin. No schema change is needed for that: `actor_role` is text.
- Failed tries are logged too, with the reason.
- The Vercel log line stays as now: no message text, no key.

### 3c. Undo, per action

Undo is allowed for **24 hours, only on the assistant's own action, only if nobody has changed the record since**. Otherwise it says "That was changed since; undo it on the page." Nothing is ever hard-deleted.

| Action | Undo |
|---|---|
| `log_visit` | Visit set to review status `dismissed` (the "Not a visit" mark that exists, migration 103): it stops counting everywhere. |
| `create_complaint` | Needs a "made by mistake" void mark (later migration) that hides it from lists, scores and the board, and takes its paper down. If the sub was already told, the undo **says so** and offers a `text_sub` "please ignore" (with its own read-back). |
| `create_extra_job` (paper) | The paper is taken down (`finishPaper` / unpin). |
| `add_cw_now_task` | `cancelTask` (as the bridge's cancel; the sub sees it cancelled). |
| `pin` | The paper is taken down. |
| `pin_done` | Pinned back (`/api/board` done with `on:false`, which exists). |
| `add_account_update` | Needs a hidden mark on account updates (later migration); until then, no undo. The read-back says "this can't be undone by voice yet". |
| `text_sub` | **Cannot be undone.** The read-back says so before "yes". After it, only a follow-up correction text (a new `text_sub`). |

"Undo that" means the assistant's last done action in the past 24 hours. `undo {actionId}` can name an older one.

### 3d. Owner only, with a key that can be turned off

- Voice actions act **as the owner** and only for the owner. Managers keep Ask Muse in the app, under their own login, with Yes buttons.
- **Muse voice key:** `MUSE_API_TOKEN` (32+ characters), as now. Add a **Settings → Assistants** owner switch, "Voice actions on/off", stored in feature settings. When it's off, every action and read refuses at once, even with the right key. To rotate the key, change it in Vercel.
- **Claude connector:** OAuth, owner login only (section 4). The same switch turns it off, plus **Revoke all connector tokens**.
- **Limits:** writes 30 an hour, texts under the app-wide SMS limits, `add_cw_now_task` 20 an hour as now. Too many failed keys in a row turn the switch off and email the owner.
- Production stays Postgres-only for these actions. While `SHEETS_READ_ONLY` / dry-run env vars are set, `commit` refuses, so practice tests can't send texts.

---

## 4. The Claude connector (remote MCP server)

- **Endpoint:** `POST /api/mcp` on the CRM, MCP Streamable HTTP transport.
  - Tools come straight from the registry: one tool per read action, `prepare_<action>` for each write or send, plus `confirm_action`, `undo_action` and `recent_actions`.
  - Tool annotations: reads `readOnlyHint: true`; `confirm_action` `destructiveHint: false`, `openWorldHint: true` for sends. Claude's own approval prompt is then a second check, not the only one.
- **Auth:** OAuth 2.1, which Claude's custom connectors use.
  - `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` metadata.
  - `/api/mcp/oauth/authorize`: the owner logs in with the normal CRM login and taps **Allow**. Managers are refused.
  - `/api/mcp/oauth/token`: short access tokens (1 hour), refresh tokens (30 days), stored hashed in a new table, revocable from Settings.
  - Dynamic client registration, or one fixed client id and secret entered in Claude's connector settings (simpler; preferred).
  - PKCE required. Redirect URIs limited to Claude's.
- **proxy.ts:** `/api/mcp` and `/.well-known/oauth-*` become public paths that check their own token, the same pattern as `/api/muse` and `/api/cron`.
- **Same safety:** the connector is just another adapter. It gets the read-back sentence from `prepare_*` and must call `confirm_action` after the person says yes. Logs say "Claude for Andres".
- **Privacy:** the repo is public, so no keys, ids or test data go in it. Text sent to Claude contains customer and sub data. That's the same exposure as Ask Muse sending it to Muse; the owner should decide (open question 3).

---

## 5. Spoken-friendly answers

When the request comes by voice (Muse voice, or the connector with `voice: true`), `speak()` is used:

- One to three short sentences. No tables, links, ids, markdown or emoji.
- Lists: the first 3, then "and 9 more". Names in full, numbers rounded ("about 4 miles").
- Dates as words ("next Tuesday, December 15"); times as "7 pm".
- Every write answers with the read-back, then after yes: "Done. Say 'undo that' to take it back." For a text: "Sent to Grace Cleaning."
- Errors in one sentence with what to do: "I found three accounts called Acme. Which one: Acme Plaza, Acme Tools or Acme Paramus?"
- In Spanish when asked in Spanish, as Ask Muse does now.

Ask Muse keeps its card and buttons. `speak()` is only for voice.

---

## 6. Build order (each a separate branch, each owner-approved)

1. **Core**: `lib/assistant/` registry, pending actions, Activity Log role, the Settings switch, migration (`assistant_actions` + switch). Reads only, through `/api/muse/actions`.
2. **Low-risk writes**: `pin`, `pin_done`, `add_account_update`, `add_cw_now_task` (moving the bridge on top of it), `log_visit`, with undo.
### 6a. Step 2 as built

| Action | Saves with | Read-back says | Undo |
|---|---|---|---|
| `log_visit` {account, text, visitType?, date?} | `addVisit` (the Visits form's save), manager = the person | account, type, day, the note | marked "Not a visit" (`review_status = 'dismissed'`, migration 104), only if the visit was not edited since. A check-in "OK" paper the visit took down stays down. |
| `add_cw_now_task` {account, text, dueDate?} | `createTask` + `deliverNewTask` (the office's Save and send), to the account's assigned sub | sub, account, task, due day, and "Their team gets a text" (or an email / nobody, as it will really go) | `cancelTask` (calendar event removed; the sub sees it cancelled) |
| `pin` {text, square?, account?} | `pinPaper` + `notifyBoardSquare` | the words, whose square, the account, and "<name> gets a text" when that will happen | the paper is taken down (Done tray, "Undone by voice (<name>)") |
| `pin_done` {paper, account?} | the board's own Done: `finishToDoOfPin`, `afterToDoDone`, `finishProblemOfPin`, `finishPaper` | which paper | pinned back (`finishPaper` off + reopen), only if still in the Done tray as voice left it |
| `add_account_update` {account, text} | `addAccountUpdate`, type Note, no email | the account and the note, "No email goes out", and until 114 runs "This one can't be undone yet" | hidden (`hidden_at`, migration 114); hidden updates leave the Updates list and the account Summary |

- Accounts by name: exact name first, then part of the name, then every word of it ("AAMCO Ridgefield Park" finds "AAMCO - Ridgefield Park"). Two to five matches: Muse asks which one, naming the town when names repeat. More: "say more of the name". Never a guess.
- Papers by words or account: more than one match, Muse names up to three and asks. Extra jobs and CW Now to-dos are refused ("on its own page"), as on the board.
- `add_cw_now_task` counts as a **send** (10 an hour); the others as writes (30 an hour).
- A stop the person should hear (a visit to-do's pin, a portal pin) is said as it is; nothing is saved.
- Drive mode: short answers ("yes", "sí", "deshaz eso") keep the conversation's language.
- Tested on practice as Greg, Dec 8: each action read-back → yes → done → undo; "no" drops it; "Columbia" asked which of 3, "the first one" picked it; Spanish visit end to end; a price change refused. Migration 114's hide tested inside a transaction that was rolled back.

3. **Complaints and the extra-job paper**: `create_complaint` (with the void mark), `create_extra_job`.
4. **`text_sub`**.
5. **Claude connector**: `/api/mcp` + OAuth + token table + Revoke.
6. **Ask Muse** moved onto the registry (its 4 actions unchanged for the user).

Each step: tested on practice with sends off; tsc, ESLint and build run separately; migrations run by the owner after a backup.

---

## 7. Open questions for the owner

1. **Muse voice:** can the outside Muse agent make two calls (prepare, then confirm after the spoken yes)? If not, the bridge cannot get voice writes beyond what it has today.
2. **Complaint by voice:** tell the sub automatically (as the office form does) or default to not telling them?
3. **Claude connector:** OK to send customer and sub details to Claude, as Ask Muse does to Muse?
4. **Undo for account updates and complaints** needs small migrations (a hidden or void mark). Build them, or leave those two without undo?
5. **Managers:** voice is owner-only in this plan. Should managers get it later, under their own login (connector only)?
