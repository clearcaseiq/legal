-- Removes everything grant.sql created. Safe to run at any time.
--
--   psql -d "<owner connection>" -v ON_ERROR_STOP=1 -f revoke.sql

-- Password expiry blocks new logins only, so close any open session first.
ALTER ROLE impact_reader NOLOGIN;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'impact_reader';

BEGIN;
SET LOCAL lock_timeout = '3s';
DROP VIEW impact_ro.cases, impact_ro.deadline_tasks, impact_ro.leads;
DROP FUNCTION impact_ro.facts_object(text);
-- No CASCADE: this fails if anything unexpected was added to the schema.
REVOKE ALL ON SCHEMA impact_ro FROM impact_reader;
DROP SCHEMA impact_ro;
DROP ROLE impact_reader;
COMMIT;

-- Both must return zero rows.
SELECT rolname FROM pg_roles WHERE rolname = 'impact_reader';
SELECT nspname FROM pg_namespace WHERE nspname = 'impact_ro';
