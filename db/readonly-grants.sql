-- The Personal Assistant's read-only logins (docs/ask-claude-setup.md):
-- what crm_reader_owner and crm_reader_manager may read. NOT a migration
-- (it is not numbered and never recorded in schema_migrations).
--
-- Run automatically at the end of every migration run that applied a file
-- (scripts/migrate/apply.mjs and apply-production.mts, through
-- scripts/migrate/lib/readonly-grants.mjs), so new tables and columns become
-- readable with no step to remember. Also safe to paste into the Neon SQL
-- Editor by hand: it takes every right away first, then gives it again, so
-- running it twice changes nothing.
--
-- A login that does not exist (the practice database, or before the setup)
-- is skipped: then this does nothing at all.
--
--   crm_reader_owner    every table except the secret ones; every column except secrets
--   crm_reader_manager  the same minus every money column (money is owner only, as on the pages)
--
-- Keep the blocked tables and the secret-column words the same as
-- lib/claude/readonly-db.ts (BLOCKED_TABLES, SECRET_COLUMN).

DO $$
DECLARE
  t record;
  r record;
  cols text;
  secret text := '(password|token|secret|_enc$|_hash$|api_key)';
  money  text := '(revenue|price|pay($|_)|_pay|amount|commission|cost|margin|total)';
  blocked text[] := ARRAY['manager_accounts','portal_users','portal_tokens','portal_access','board_tv_links',
                          'markate_connection','bouncie_connection','assistant_access','sub_setup_links','sub_pins',
                          'schema_migrations','migration_runs','migration_issues','migration_overrides',
                          -- Ava's per-person tables (117): one person's questions, chats and settings are not another's to read.
                          'ava_suggestions','ava_questions','ava_chat_summaries','ava_pushes','ava_person_settings'];
BEGIN
  FOR r IN
    SELECT rolname, rolname = 'crm_reader_manager' AS no_money
    FROM pg_roles WHERE rolname IN ('crm_reader_owner', 'crm_reader_manager')
  LOOP
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r.rolname);
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', r.rolname);
    FOR t IN
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND NOT (table_name = ANY (blocked))
    LOOP
      SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t.table_name
        AND column_name !~* secret
        AND (NOT r.no_money OR column_name !~* money);
      IF cols IS NOT NULL THEN
        EXECUTE format('GRANT SELECT (%s) ON public.%I TO %I', cols, t.table_name, r.rolname);
      END IF;
    END LOOP;
  END LOOP;
END $$;
