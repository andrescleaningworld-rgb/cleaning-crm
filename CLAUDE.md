# Cleaning World CRM: notes for Claude Code

## Keep Ava's guide current (always)

Ava, the CRM's AI assistant (`/claude`, `lib/claude/`), answers "how do I…",
"where is…" and "what is…" questions only from two places:

1. `docs/crm-guide.md`: what each page is for, who uses it, how the parts
   connect, the data map and the glossary (section 5 is not read by Ava).
2. `lib/helpContent.ts`: the staff Help page, step by step, in English AND
   Spanish (same ids, same order in both).

If they are out of date, Ava gives wrong steps. So, in the same piece of work
as any change that staff can see (a new page, button, step, field, rule or
setting; a renamed or removed one):

- Update the matching section of `docs/crm-guide.md` (and its glossary for a
  new word). Add a section for a new page under the right group in section 2.
- Update or add the Help section in `lib/helpContent.ts`, in BOTH languages.
  Button labels stay in English in the Spanish text. 3 to 6 short steps.
- Describe only what the app does today; leave out anything switched off.
- No secrets, keys, passwords or real customer data in either file (the repo
  is public).
- In your final message, say which guide and Help sections you changed (or
  why none needed to change).

Ava reads `docs/crm-guide.md` at run time (`lib/claude/guide.ts`, file
included for `/api/claude` in `next.config.ts`). If you rename or move it,
change both places.
