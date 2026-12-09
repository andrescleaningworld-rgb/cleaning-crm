# Connecting the Muse voice agent to the CRM

How to connect Muse (the voice agent outside the CRM) to the CRM's voice actions. Dec 2026.

## What changes from the old connection

| | Old: CW Now to-dos only | New: voice actions |
|---|---|---|
| Address | `/api/muse/cw-now-tasks` | `/api/muse/actions` |
| Key | `MUSE_API_TOKEN`, one shared key kept in Vercel | **your own voice key**, made by you in the CRM |
| Header | `Authorization: Bearer <key>` | `Authorization: Bearer <key>`, the same header |
| Method | GET for lists, POST for changes | **POST only**, a JSON body with `op` |
| Who it acts as | "Muse (voice)", nobody in particular | **you**, logged as "Muse (voice) for Andrés" |

The old connection keeps working; nothing about it changed. Both can be in Muse at the same time.

## 1. Get your voice key

1. Log in to the CRM: Settings → **Assistants**.
2. Under "Who can use assistants", tap **Turn on** next to your name. Only the owner sees this list.
3. In the **You** card, tap **Make my voice key**.
4. Copy the key into Muse right away. It starts with `cwv_` and is **shown only once**. The CRM keeps only a scrambled copy and can never show it again.

- **Lost it?** Tap **Make a new key**; the old one stops working at once.
- **Pause Muse?** Tap **Turn off** next to your name, which stops everything immediately. **Remove my key** takes the key away for good.
- **Keep the key private:** anyone who has it can ask the CRM as you. Never paste it in a chat, an email or a document.

## 2. Where it goes

- **URL:** `https://cleaning-crm-xi.vercel.app/api/muse/actions`
- **Method:** `POST`
- **Headers:**
  ```
  Authorization: Bearer YOUR_KEY_HERE
  Content-Type: application/json
  ```

Replace `YOUR_KEY_HERE` with your key (the whole `cwv_...` text, with no spaces). Everything else stays exactly as written.

Every reply is JSON with `success` and **`say`**. `say` is a short sentence made to be read out loud as it is.

## 3. The calls

### What can I ask?
```json
{ "op": "list" }
```
Reply: `{ "success": true, "person": "Andrés", "role": "owner", "actions": [ { "name": "open_complaints", "kind": "read", "about": "…" }, … ] }`

### A lookup
```json
{ "op": "run", "name": "open_complaints", "input": {}, "language": "en" }
```
Reply:
```json
{
  "success": true,
  "say": "Open complaints: 10. Tuesday, September 22 Paris Baguette, Open, Urgent, team not following scope of work. … And 7 more.",
  "text": "open_complaints: 10\n- 2026-09-22 Paris Baguette [Open, Urgent] …"
}
```
- **`say`** is what to speak.
- **`text`** is the full detail, for Muse to think with: answering a follow-up, or finding an account's id. It's not for reading out.
- Use `"language": "es"` when the person speaks Spanish.

### A read-back (an action, not done yet)
Every action (the list is under "The actions and what they take" below) works like this:
```json
{ "op": "run", "name": "pin", "input": { "text": "Call Acme about the keys" } }
```
Reply:
```json
{ "success": true, "say": "Put a paper on Greg's square: Call Acme about the keys. Greg gets a text. Say yes to do it.", "actionId": "AAxxxxxxxx", "expiresAt": "2026-12-09T15:05:00.000Z" }
```
**Nothing has been done yet.** Speak `say`, then wait for the person to answer.

### The "yes" (confirm)
Only after the person says yes out loud:
```json
{ "op": "confirm", "actionId": "AAxxxxxxxx" }
```
Reply: `{ "success": true, "say": "Done. …", "actionId": "AAxxxxxxxx" }`

- **5-minute limit:** a read-back expires 5 minutes after it's made. After that the reply is "That one expired. Ask me again."
- **Once only:** a second confirm answers "That one was already done."

### "Undo that"
```json
{ "op": "undo" }
```
Undoes your last action from the past 24 hours. To undo a specific one, send `{ "op": "undo", "actionId": "AAxxxxxxxx" }`. Reply: `{ "success": true, "say": "…" }`. Some actions can't be undone; their read-back says so before you say yes.

### "What did I just do?"
```json
{ "op": "recent" }
```

### When it says no

| Status | `say` (shortened) | Meaning |
|---|---|---|
| 401 | Not allowed. | Wrong or removed key |
| 403 | Voice actions are turned off for you… | The owner turned this person off |
| 403 | Only the owner can ask for that. | Owner-only data, such as sales totals |
| 404 | I can't do that by voice. | Not an action the CRM offers |
| 409 | That one expired. Ask me again. | No yes within 5 minutes |
| 429 | That's a lot for one hour. | Hourly limit per person |

Every reply, even a refusal, has a `say` that can be spoken as it is.

### The lookups and what they take

All inputs are optional unless marked *(needed)*. Dates are `YYYY-MM-DD`; `"me"` as manager means the person asking.

| name | input |
|---|---|
| `find_accounts` | name, manager, status (active / paused / cancelled / inactive), city |
| `account_snapshot` | accountId *(needed; get it from find_accounts' `text`)* |
| `open_complaints` | accountId, manager |
| `not_visited` | days *(needed)*, manager |
| `extra_jobs` | status (open / done), manager, from, to |
| `cw_now_open` | accountId |
| `pin_board` | manager |
| `sales_totals` | from, to: **owner only** |
| `visits` | accountId, manager, from, to; or sub (that sub's own visit log) |
| `supply_orders` | accountId, manager, status (open / all) |
| `sub_schedule` | accountId or sub, status (active / all) |
| `whos_free` | weekdays *(needed, e.g. "Tuesday")*, time *(needed, e.g. "7 pm")*, minutes, near (an account, a town or an address), miles |
| `sub_info` | sub *(needed)* |
| `cw_now_status` | accountId, manager, status (not-set-up / not-used / in-use / stopped) |
| `new_accounts` | manager |
| `checkins` | accountId, status (great / ok / attention / none), from, to |
| `portal_requests` | accountId, status (open / done / all) |
| `at_risk` | manager, status (red / yellow) |

### The actions and what they take

Each one only READS BACK at first; it is saved after `confirm`. *(needed)* = Muse must have it; when it's missing, the CRM's `say` asks for it.

| name | input | what it does |
|---|---|---|
| `log_visit` | account *(needed)*, text *(what you saw)*, visitType, date | logs a manager visit |
| `add_cw_now_task` | account *(needed)*, text *(needed)*, dueDate | sends the sub's team a CW Now to-do (they get a text) |
| `pin` | text *(needed)*, square (a manager's name, "office", or "me"), account | puts a paper on the Pin Board |
| `pin_done` | paper (words on it), account | marks a paper done |
| `add_account_update` | account *(needed)*, text *(needed)* | a note in the account's Updates, no email |
| `add_complaint` | account *(needed)*, text *(needed)*, priority (Low / Medium / High / Urgent), notify (false = don't tell the sub) | a complaint. **The read-back says whether the sub gets a text and an email; nothing is sent without the yes.** |
| `add_extra_job` | account *(needed)*, text *(needed)*, price **or** noCharge true, sub + subPay **or** inHouse true (+ crew), date, soldBy, source (call / text / email / portal) | an extra job with its Sale and commission; the office gets the email |
| `edit_account` | account *(needed)*, field *(needed: contact name / phone / email / alarm code / access notes / gate code)*, value *(needed)*, mode (add / replace) | changes ONE of those fields, nothing else |

"account" is the name as said; when two accounts match, the CRM asks which one.

## 4. Tool definition to paste into Muse

### OpenAPI (if Muse takes an OpenAPI file)
```yaml
openapi: 3.1.0
info:
  title: Cleaning World CRM — voice actions
  version: "1.0"
  description: >
    Look things up in the Cleaning World CRM and, after the person says yes out loud, do work in it.
    Every reply has "say": a short sentence to speak as it is.
servers:
  - url: https://cleaning-crm-xi.vercel.app
security:
  - voiceKey: []
components:
  securitySchemes:
    voiceKey:
      type: http
      scheme: bearer
      description: The person's own voice key (cwv_...), from CRM Settings → Assistants. Never a shared key.
  schemas:
    Reply:
      type: object
      properties:
        success: { type: boolean }
        say: { type: string, description: "Speak this as it is." }
        text: { type: string, description: "Full detail of a lookup, for follow-ups. Do not read it out." }
        actionId: { type: string, description: "Set on a read-back. Send it with op confirm ONLY after the person says yes." }
        expiresAt: { type: string, format: date-time }
paths:
  /api/muse/actions:
    post:
      operationId: crm
      summary: One call for everything (op says what).
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [op]
              properties:
                op:
                  type: string
                  enum: [list, run, confirm, undo, recent]
                  description: >
                    list = what can be asked. run = a lookup (answered at once) or an action (READ BACK only, nothing done).
                    confirm = do the read-back action, ONLY after the person said yes. undo = undo the person's last action.
                    recent = the person's last actions.
                name:
                  type: string
                  description: "With op run: the lookup or action name, e.g. open_complaints, whos_free, not_visited."
                input:
                  type: object
                  description: "With op run: its details, e.g. {\"days\": 30} or {\"weekdays\": \"Tuesday\", \"time\": \"7 pm\", \"near\": \"Paramus\"}."
                  additionalProperties: true
                actionId:
                  type: string
                  description: "With op confirm or undo: the actionId from the read-back."
                language:
                  type: string
                  enum: [en, es]
                  description: "es when the person speaks Spanish."
      responses:
        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/Reply" } } } }
        "401": { description: Wrong or removed key, content: { application/json: { schema: { $ref: "#/components/schemas/Reply" } } } }
        "403": { description: Turned off, or owner only, content: { application/json: { schema: { $ref: "#/components/schemas/Reply" } } } }
        "409": { description: Expired, already done, or not possible, content: { application/json: { schema: { $ref: "#/components/schemas/Reply" } } } }
        "429": { description: Hourly limit, content: { application/json: { schema: { $ref: "#/components/schemas/Reply" } } } }
```

### Function tools (if Muse takes tools / functions instead)
All four call the same URL with the same header; each fills in `op` itself.
```json
[
  {
    "name": "crm_lookup",
    "description": "Look something up in the Cleaning World CRM. Also starts an action, but then it only READS IT BACK (nothing is done). Speak the reply's 'say'.",
    "parameters": {
      "type": "object",
      "properties": {
        "name": { "type": "string", "description": "Lookup or action name, e.g. open_complaints, not_visited, whos_free, find_accounts, at_risk" },
        "input": { "type": "object", "description": "Its details, e.g. {\"days\": 30}" },
        "language": { "type": "string", "enum": ["en", "es"] }
      },
      "required": ["name"]
    },
    "request": { "method": "POST", "body": { "op": "run", "name": "{name}", "input": "{input}", "language": "{language}" } }
  },
  {
    "name": "crm_confirm",
    "description": "Do the action that was just read back. ONLY call this right after the person clearly said yes out loud to that read-back.",
    "parameters": { "type": "object", "properties": { "actionId": { "type": "string" } }, "required": ["actionId"] },
    "request": { "method": "POST", "body": { "op": "confirm", "actionId": "{actionId}" } }
  },
  {
    "name": "crm_undo",
    "description": "Undo the person's last CRM action (within 24 hours), or the one with this actionId.",
    "parameters": { "type": "object", "properties": { "actionId": { "type": "string" } } },
    "request": { "method": "POST", "body": { "op": "undo", "actionId": "{actionId}" } }
  },
  {
    "name": "crm_list",
    "description": "List what can be looked up or done in the CRM for this person.",
    "parameters": { "type": "object", "properties": {} },
    "request": { "method": "POST", "body": { "op": "list" } }
  }
]
```
The `request` lines show what each tool sends. Tool formats differ between apps, so if Muse's format has no such field, set up each tool as a POST to the URL with that body.

## 5. Instructions to paste into the Muse agent

```
You are my voice assistant for Cleaning World, my commercial cleaning company. I am usually driving.

THE CRM
- For any question about Cleaning World (accounts, customers, complaints, visits, subs and their schedules, who's free, supplies, CW Now, the Pin Board, check-ins, new accounts, at-risk accounts, sales), ALWAYS ask the CRM with the crm tool first. Never answer from memory and never guess numbers or names.
- Speak the reply's "say" as it is, or shorter. Use "text" only to answer a follow-up or to find an account's id. Never read ids, links or long lists out loud.
- If the CRM says it can't, or it's off, or there's an error, say that in one sentence. Don't retry more than once.

ACTIONS: ALWAYS READ BACK, WAIT FOR MY YES
- Anything that changes the CRM is two steps. First call it: the CRM only answers with a read-back sentence and an actionId. Nothing is done yet.
- Say the read-back out loud, word for word, then STOP and wait for my answer.
- Send the confirm ONLY if I clearly say yes ("yes", "do it", "go ahead", "sí", "dale", "hazlo"). Anything else (no, wait, change it, silence, a new question) means do NOT confirm. If I want it changed, make a new read-back.
- Never confirm on your own, never confirm two things with one yes, never confirm something I didn't hear read back, and never confirm after the read-back has expired: start again instead.
- "Undo that" / "deshaz eso": call undo and say what the CRM answers.
- You can never delete anything, change an account's price, sub pay, status or sub, or message a customer. If I ask, say it has to be done in the CRM.
- A complaint: say the read-back as it is (it says whether the sub gets a text). If I say "no text", make it again with notify false.

HOW TO TALK
- Short: one to three sentences. I'm driving. No lists longer than three, no tables, no links, no ids.
- Numbers rounded, dates as words ("next Tuesday"), times as "7 pm".
- If something is unclear (two accounts with the same name, a missing day or time), ask one short question.
- If I speak Spanish, answer in Spanish and send language "es". Keep names of pages and buttons in English.
```

## 6. First tests (lookups only: nothing changes)

1. **"How many open complaints do we have?"** → `open_complaints`. You should hear "Open complaints: …" and up to three of them.
2. **"Who's free Tuesday at 7 pm near Paramus?"** → `whos_free` with weekdays Tuesday, time 7 pm, near Paramus. You should hear the nearby subs, closest first.
3. **"¿Qué cuentas no se han visitado en 30 días?"** → `not_visited` with days 30, language es. The fixed words should come back in Spanish, for example "Cuentas sin visita: …".

Afterwards, Settings → Assistants (Recent assistant activity) and Settings → Activity Log both show these three as "Muse (voice) for Andrés".

**If it fails:**
- **"Not allowed.":** check the key (all of it, starting with `cwv_`) and that the header reads `Authorization: Bearer ` followed by the key.
- **"turned off":** turn yourself on in Settings → Assistants.
