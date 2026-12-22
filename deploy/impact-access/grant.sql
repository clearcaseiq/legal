-- Temporary read-only access for the P0 deadline impact assessment.
-- Run once by the database owner, after approval. It adds one schema, three
-- views, one function and one role. It does not touch any existing table.
--
--   psql -d "<owner connection>" -v ON_ERROR_STOP=1 -v valid_until="2026-12-23 03:00+00" -f grant.sql
--   then, in the same psql session type:  \password impact_reader
--
-- The role gets no privilege on any table in the public schema. The views expose
-- IDs, dates, state, claim type and status only: no names, contact details,
-- narrative, injuries, medical information, documents or money.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE SCHEMA impact_ro;
REVOKE ALL ON SCHEMA impact_ro FROM PUBLIC;

-- Case facts are JSON stored as text. One malformed row must not stop the run.
CREATE FUNCTION impact_ro.facts_object(value text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE parsed jsonb;
BEGIN
  parsed := value::jsonb;
  RETURN CASE WHEN jsonb_typeof(parsed) = 'object' THEN parsed END;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION impact_ro.facts_object(text) FROM PUBLIC;

CREATE VIEW impact_ro.cases AS
SELECT
  a.id,
  a."claimType",
  a."venueState",
  a.status,
  a."manualReviewStatus",
  a."manualReviewReason",
  (f.j IS NOT NULL) AS "factsReadable",
  jsonb_build_object(
    'claimType', f.j -> 'claimType',
    'venue', jsonb_build_object('state', f.j #> '{venue,state}'),
    'incident', jsonb_build_object(
      'date', f.j #> '{incident,date}',
      'dateApproximate', f.j #> '{incident,dateApproximate}',
      'discoveryDate', f.j #> '{incident,discoveryDate}',
      'discoveredDate', f.j #> '{incident,discoveredDate}',
      'dateOfDeath', f.j #> '{incident,dateOfDeath}',
      'deathDate', f.j #> '{incident,deathDate}',
      -- Yes/no only: the entity's name is not needed.
      'publicEntity', coalesce(f.j #>> '{incident,publicEntity}', '') NOT IN ('', 'false', '0')
    ),
    'defendant', jsonb_build_object(
      'government', coalesce(f.j #>> '{defendant,government}', '') NOT IN ('', 'false', '0')
        OR coalesce(f.j #>> '{defendant,type}', '') = 'government'
    ),
    'plaintiffContext', jsonb_build_object(
      'dateOfBirth', coalesce(
        f.j #>> '{plaintiffContext,dateOfBirth}',
        f.j #>> '{plaintiffContext,birthDate}',
        f.j #>> '{plaintiffContext,dob}'
      )
    ),
    'intakeData', jsonb_build_object(
      'injuredParty', f.j #> '{intakeData,injuredParty}',
      'incidentDateApproximate', f.j #> '{intakeData,incidentDateApproximate}',
      'branch', jsonb_build_object('defendantType', f.j #> '{intakeData,branch,defendantType}')
    ),
    'injuredParty', f.j -> 'injuredParty',
    'incidentDateApproximate', f.j -> 'incidentDateApproximate',
    'discoveryDate', f.j -> 'discoveryDate',
    'dateOfDeath', f.j -> 'dateOfDeath',
    'deathDate', f.j -> 'deathDate'
  ) AS facts
FROM public.assessments a
CROSS JOIN LATERAL (SELECT impact_ro.facts_object(a.facts) AS j) f;

CREATE VIEW impact_ro.deadline_tasks AS
SELECT t."assessmentId", t."dueDate", t.status
FROM public.case_tasks t
WHERE t."mergedIntoId" IS NULL
  AND t."dueDate" IS NOT NULL
  AND (t."deadlineType" = 'sol' OR t."taskType" = 'statute');

CREATE VIEW impact_ro.leads AS
SELECT l."assessmentId", l.status, l."lifecycleState"
FROM public.lead_submissions l;

-- No password yet, so nobody can log in until the owner sets one.
CREATE ROLE impact_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT
  CONNECTION LIMIT 2
  VALID UNTIL :'valid_until';
ALTER ROLE impact_reader SET default_transaction_read_only = on;
ALTER ROLE impact_reader SET statement_timeout = '10s';
ALTER ROLE impact_reader SET lock_timeout = '1s';
ALTER ROLE impact_reader SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE impact_reader SET search_path = impact_ro;

GRANT USAGE ON SCHEMA impact_ro TO impact_reader;
GRANT EXECUTE ON FUNCTION impact_ro.facts_object(text) TO impact_reader;
GRANT SELECT ON impact_ro.cases, impact_ro.deadline_tasks, impact_ro.leads TO impact_reader;

COMMIT;
