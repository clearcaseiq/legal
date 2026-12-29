-- Removes everything grant.sql added. Run by the database owner straight after
-- the assessment, or at once if anything looks wrong. Safe to run again.

-- Expiry blocks new logins only, so close any open session first.
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'impact_reader') AS present \gset
\if :present
ALTER ROLE impact_reader NOLOGIN PASSWORD NULL;
SELECT count(pg_terminate_backend(pid)) AS sessions_closed FROM pg_stat_activity WHERE usename = 'impact_reader';
\endif

BEGIN;
SET LOCAL lock_timeout = '3s';
DROP VIEW IF EXISTS impact_ro.cases, impact_ro.deadline_tasks, impact_ro.leads, impact_ro.deadline_rejections,
  impact_ro.unfinished_intakes;
DROP FUNCTION IF EXISTS impact_ro.deadline_facts(text, text);
DROP FUNCTION IF EXISTS impact_ro.word(text, text);
\if :present
REVOKE ALL ON SCHEMA impact_ro FROM impact_reader;
\endif
-- No CASCADE: this fails if anything unexpected was added to the schema.
DROP SCHEMA IF EXISTS impact_ro;
DROP ROLE IF EXISTS impact_reader;
COMMIT;

-- All three must be 0.
SELECT (SELECT count(*) FROM pg_roles WHERE rolname = 'impact_reader') AS roles_left,
       (SELECT count(*) FROM pg_namespace WHERE nspname = 'impact_ro') AS schemas_left,
       (SELECT count(*) FROM pg_stat_activity WHERE usename = 'impact_reader') AS sessions_left;
