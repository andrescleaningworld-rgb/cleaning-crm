# Personal Assistant (made with Claude): setup

The Personal Assistant (button: **Assistant**) replaces Muse as the CRM's
hands-free helper. Code: `lib/claude/agent.ts` (the agent loop),
`lib/claude/readonly-db.ts` (the read-only database search),
`lib/claude/personal.ts` (who you are, your notes, the heads-up),
`lib/assistant/writes-claude.ts` (its extra actions), `app/claude/page.tsx`
(the screen), `app/api/claude/*` (the routes).

Nothing here needs a migration. Muse stays in the code: Settings → Assistants →
**Switch back to Muse** turns it back on for everyone (no deploy needed).

## 1. Neon: two read-only logins (once)

Two logins, both read-only:

- `crm_reader_owner` sees every table except the secret ones.
- `crm_reader_manager` sees the same, minus every money column (prices, sub pay, sales amounts, commission, costs), because money is owner only on the pages.

Postgres itself refuses what a login may not read.

**Make them with SQL, not with Neon's "New role" button.** Neon adds roles made in its Console to its admin group, which can read and write everything.

1. Make two strong passwords. In any browser tab, press F12, open Console, and run this twice. Copy each result:

   ```js
   crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "")
   ```

2. In Neon, open the project, then **SQL Editor**. Pick the **production** branch (the one `DATABASE_URL` uses) and the CRM's database (usually `neondb`; if yours has another name, change `neondb` below too). Paste and run this, with your two passwords:

   ```sql
   CREATE ROLE crm_reader_owner WITH LOGIN PASSWORD 'PASTE-PASSWORD-1';
   CREATE ROLE crm_reader_manager WITH LOGIN PASSWORD 'PASTE-PASSWORD-2';

   ALTER ROLE crm_reader_owner SET default_transaction_read_only = on;
   ALTER ROLE crm_reader_manager SET default_transaction_read_only = on;
   ALTER ROLE crm_reader_owner SET statement_timeout = '8s';
   ALTER ROLE crm_reader_manager SET statement_timeout = '8s';

   GRANT CONNECT ON DATABASE neondb TO crm_reader_owner, crm_reader_manager;
   GRANT USAGE ON SCHEMA public TO crm_reader_owner, crm_reader_manager;
   ```

3. In the same SQL Editor, paste and run the whole file `db/readonly-grants.sql` from the repo once. It says what each login may read.

   You never have to run it again by hand. Both migration runners (`scripts/migrate/apply.mjs` and `apply-production.mts`) run it automatically at the end of every run that applied a migration, so new tables and columns become readable by themselves. It takes every right away first and then gives it again, so repeating it is always safe. Where the two logins don't exist (the practice database), it does nothing.

4. Make the two connection strings:
   1. In Neon, open **Connect** on the production branch and copy the connection string. It looks like `postgresql://neondb_owner:xxxx@ep-….neon.tech/neondb?sslmode=require`.
   2. Replace `neondb_owner:xxxx` with `crm_reader_owner:PASSWORD-1` for the first string.
   3. Replace it with `crm_reader_manager:PASSWORD-2` for the second.

   Keep the host and everything after it as they are.

5. Optional check, in the SQL Editor. This must fail with "permission denied":

   ```sql
   SET ROLE crm_reader_manager;
   SELECT monthly_revenue FROM accounts LIMIT 1;
   ```

   Then run `RESET ROLE;`.

## 2. Vercel: the settings (once)

Project → **Settings → Environment Variables**. Tick **Production** only, not Preview: a preview must never read production.

| Name | Value |
|---|---|
| `ANTHROPIC_API_KEY` | Your Claude API key from console.anthropic.com → API Keys. The CRM may already have one (translations and the AI task page use it). If it is listed already, leave it. |
| `DATABASE_READONLY_URL` | The `crm_reader_owner` connection string from step 1.4 |
| `DATABASE_READONLY_MANAGER_URL` | The `crm_reader_manager` connection string from step 1.4 |

Then **Deployments → the latest one → ⋯ → Redeploy**, so the new settings are read.

Without the two `DATABASE_READONLY_*` settings the assistant still works. It then uses only the CRM's named lookups (board, complaints, not visited, who's free, …), not "look up anything".

## 3. In the CRM

- **Settings → Assistants**:
  - **Which assistant** says *Personal Assistant* (the default).
  - Turn **on** each manager who should use it. The owner is always on.
- The header's **🎙 Assistant** and the floating **Assistant** button open it (`/claude`).

## What it does, and the rules

- **Reads**: it never asks first. It can run any SELECT on the read-only login: one statement, 8 seconds at most, at most 200 rows, and the New York time zone. It also has the CRM's named lookups.
  - "Stops" means Bouncie stops, leaving out drive-bys under 5 minutes.
  - "Visits" means logged visits.
  - Questions cover the whole CRM.
- **Who you are**:
  - "My accounts", "my board", "my stops", "my to-dos" and "remind me" mean the logged-in person's own.
  - It greets them by first name.
  - It keeps up to 10 short notes per person when asked ("always show me Greg's stops first"). They're stored in the settings table under `assistant-notes:<login id>`, saved at once and written in the Activity Log.
- **Heads-up**: when the assistant opens, it gives one sentence about:
  - papers stuck 3 or more days in their board square;
  - complaints from the last 2 days on their accounts;
  - their to-dos and CW Now to-dos due today.

  The sentence is shown at once and said out loud when the mic starts, before it listens.
- **Changes**: Claude prepares them, the CRM checks them and makes the read-back, and Claude says in one sentence what it will do. One spoken **yes** (or the Yes button) does every change from that request. Anything else drops them. "Undo that" asks first.
- **Actions it has**:
  - pin and pin done;
  - add, update and close complaints (closing needs an after photo on the page, or a reason no photo is needed);
  - create extra jobs;
  - add and cancel CW Now to-dos;
  - log and edit visits;
  - add a note to an account;
  - edit account contact details and codes;
  - mark supply orders;
  - text a sub or a manager.

  Each one saves with the page's own code and appears in the Activity Log as "Personal Assistant for <person>".
- **Never**:
  - deletes;
  - prices or sub pay;
  - texts to customers (and anything a customer sees says "team", never "sub").
- **Voice**:
  - Meta's speech-to-text (the Recorder's) turns speech into words.
  - It answers in the female voice set in Settings.
  - It listens again by itself.
  - "Stop" or "goodbye" ends it.
  - Mute stops the talking only.
