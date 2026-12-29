-- Temporary read-only access for the P0 deadline impact assessment.
-- Run once by the database owner, after approval, as set out in RUNBOOK.md.
-- Adds one schema, five views, two functions and one role. It does not touch
-- any existing table, and changes no privilege held by any other role.
--
-- The role gets no privilege on any table in the public schema. Apart from
-- record IDs, every value the views return is a date, a yes/no, or a word from
-- a fixed list. Anything else found in a field is withheld and only the field's
-- name is reported, so free text typed into the wrong field cannot come through.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE SCHEMA impact_ro;
REVOKE ALL ON SCHEMA impact_ro FROM PUBLIC;

-- A state, claim type or status from a fixed vocabulary, or null.
CREATE FUNCTION impact_ro.word(kind text, value text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE kind
    WHEN 'state' THEN (SELECT s FROM (SELECT regexp_replace(upper(btrim(value)), '\s+', ' ', 'g') AS s) x WHERE s = ANY (ARRAY[
      'AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI',
      'MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT',
      'VA','WA','WV','WI','WY','ALABAMA','ALASKA','ARIZONA','ARKANSAS','CALIFORNIA','COLORADO','CONNECTICUT','DELAWARE',
      'DISTRICT OF COLUMBIA','FLORIDA','GEORGIA','HAWAII','IDAHO','ILLINOIS','INDIANA','IOWA','KANSAS','KENTUCKY',
      'LOUISIANA','MAINE','MARYLAND','MASSACHUSETTS','MICHIGAN','MINNESOTA','MISSISSIPPI','MISSOURI','MONTANA','NEBRASKA',
      'NEVADA','NEW HAMPSHIRE','NEW JERSEY','NEW MEXICO','NEW YORK','NORTH CAROLINA','NORTH DAKOTA','OHIO','OKLAHOMA',
      'OREGON','PENNSYLVANIA','RHODE ISLAND','SOUTH CAROLINA','SOUTH DAKOTA','TENNESSEE','TEXAS','UTAH','VERMONT',
      'VIRGINIA','WASHINGTON','WEST VIRGINIA','WISCONSIN','WYOMING']))
    WHEN 'claim' THEN (SELECT s FROM (SELECT regexp_replace(lower(btrim(value)), '[\s-]+', '_', 'g') AS s) x WHERE s = ANY (ARRAY[
      'auto','auto_accident','premises','premises_liability','slip_and_fall','pi','personal_injury','workplace_injury',
      'workers','workers_comp','intentional_tort','toxic_exposure','other_pi','dog_bite','medmal','product',
      'nursing_home_abuse','wrongful_death','high_severity_surgery']))
    WHEN 'party' THEN (SELECT value WHERE value = ANY (ARRAY['self','child','dependent','deceased']))
    WHEN 'defendant' THEN (SELECT value WHERE value = ANY (ARRAY[
      'private','uber_lyft','delivery','trucking','company','government','not_sure','unknown']))
    WHEN 'status' THEN (SELECT lower(value) WHERE lower(value) = ANY (ARRAY[
      -- assessments and manual review
      'draft','in_progress','completed','complete','submitted','archived','deleted','pending','released','rejected',
      'request_info','compliance',
      -- leads
      'contacted','consulted','retained','declined','lost','closed','assessment_completed','routing_active',
      'attorney_review','attorney_matched','consultation_scheduled','engaged','needs_more_info','manual_review',
      'manual_review_needed','not_routable_yet','plaintiff_info_requested',
      -- tasks
      'open','done','todo','blocked','cancelled','canceled','superseded']))
  END
$$;

-- Stored JSON in, checked deadline inputs out. `kind` is 'case' for
-- assessments.facts or 'intake' for intake_leads."formSnapshot".
CREATE FUNCTION impact_ro.deadline_facts(kind text, raw text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE
  f jsonb;
  unusable text[] := '{}';
  item record;
  v text;
  d jsonb := '{}';
  day_pattern constant text :=
    '^(\d{4}(-\d{2}(-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?)?)?|\d{1,2}[/-]\d{1,2}[/-]\d{4})$';
BEGIN
  BEGIN
    f := raw::jsonb;
  EXCEPTION WHEN others THEN
    RETURN NULL;  -- One malformed row must not stop the run.
  END;
  IF jsonb_typeof(f) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;

  IF kind = 'intake' THEN
    f := jsonb_build_object(
      'claimType', f -> 'claimType',
      'venue', jsonb_build_object('state', f #> '{venue,state}'),
      'incident', jsonb_build_object('date',
        CASE WHEN f ->> 'incidentDatePreset' = 'custom' THEN f -> 'customDate' ELSE f -> 'incidentDate' END),
      'injuredParty', f -> 'injuredParty',
      'incidentDateApproximate', f ->> 'incidentDatePreset' = 'month_year',
      'intakeData', jsonb_build_object('branch', jsonb_build_object('defendantType', f #> '{branch,defendantType}'))
    );
  END IF;

  -- First non-empty spelling wins, in the order deadline-engine.ts reads them.
  FOR item IN SELECT * FROM (VALUES
    ('incident',  'date', ARRAY['{incident,date}']),
    ('discovery', 'date', ARRAY['{incident,discoveryDate}', '{incident,discoveredDate}', '{discoveryDate}']),
    ('death',     'date', ARRAY['{incident,dateOfDeath}', '{incident,deathDate}', '{dateOfDeath}', '{deathDate}']),
    ('birth',     'date', ARRAY['{plaintiffContext,dateOfBirth}', '{plaintiffContext,birthDate}', '{plaintiffContext,dob}']),
    ('state',     'state', ARRAY['{venue,state}']),
    ('claim',     'claim', ARRAY['{claimType}']),
    ('party',     'party', ARRAY['{intakeData,injuredParty}', '{injuredParty}']),
    ('defendant', 'defendant', ARRAY['{intakeData,branch,defendantType}'])
  ) AS t(name, type, paths) LOOP
    v := NULL;
    SELECT CASE WHEN jsonb_typeof(f #> p::text[]) = 'string' THEN btrim(f #>> p::text[]) ELSE '?' END
      INTO v
      FROM unnest(item.paths) WITH ORDINALITY AS u(p, n)
     WHERE coalesce(btrim(f #>> p::text[]), '') <> ''
     ORDER BY n LIMIT 1;
    CONTINUE WHEN v IS NULL;
    IF item.type = 'date' THEN
      v := CASE WHEN v ~ day_pattern THEN v END;
    ELSE
      v := impact_ro.word(item.type, v);
    END IF;
    IF v IS NULL THEN unusable := unusable || item.name::text; ELSE d := d || jsonb_build_object(item.name, v); END IF;
  END LOOP;

  -- A birth date matters only for someone who may have been a minor. Compared
  -- by year, so nobody under 18 at the incident is dropped.
  IF d ? 'birth' AND (NOT d ? 'incident' OR (
       d ->> 'birth' ~ '^\d{4}' AND d ->> 'incident' ~ '^\d{4}'
       AND left(d ->> 'incident', 4)::int - left(d ->> 'birth', 4)::int > 18)) THEN
    d := d - 'birth';
  END IF;

  RETURN jsonb_build_object(
    'claimType', d -> 'claim',
    'venue', jsonb_build_object('state', d -> 'state'),
    'incident', jsonb_build_object(
      'date', d -> 'incident', 'discoveryDate', d -> 'discovery', 'dateOfDeath', d -> 'death',
      -- Yes/no only: the entity's name is never returned.
      'publicEntity', coalesce(f #>> '{incident,publicEntity}', '') NOT IN ('', 'false', '0'),
      'dateApproximate',
        coalesce(f #>> '{incident,dateApproximate}', '') NOT IN ('', 'false', '0')
        OR coalesce(f ->> 'incidentDateApproximate', '') NOT IN ('', 'false', '0')
        OR coalesce(f #>> '{intakeData,incidentDateApproximate}', '') NOT IN ('', 'false', '0')),
    'defendant', jsonb_build_object('government',
      coalesce(f #>> '{defendant,government}', '') NOT IN ('', 'false', '0')
      OR coalesce(f #>> '{defendant,type}', '') = 'government'),
    'plaintiffContext', jsonb_build_object('dateOfBirth', d -> 'birth'),
    'intakeData', jsonb_build_object('injuredParty', d -> 'party',
      'branch', jsonb_build_object('defendantType', d -> 'defendant')),
    'unusable', to_jsonb(unusable)
  );
END $$;

REVOKE ALL ON FUNCTION impact_ro.word(text, text), impact_ro.deadline_facts(text, text) FROM PUBLIC;

CREATE VIEW impact_ro.cases AS
SELECT
  a.id,
  impact_ro.word('claim', a."claimType") AS "claimType",
  impact_ro.word('state', a."venueState") AS "venueState",
  (btrim(a."claimType") <> '' AND impact_ro.word('claim', a."claimType") IS NULL) AS "claimTypeUnusable",
  (btrim(a."venueState") <> '' AND impact_ro.word('state', a."venueState") IS NULL) AS "venueStateUnusable",
  impact_ro.word('status', a.status) AS status,
  impact_ro.word('status', a."manualReviewStatus") AS "manualReviewStatus",
  impact_ro.deadline_facts('case', a.facts) AS facts
FROM public.assessments a;

-- Merged tasks are included and marked, so an old date is not mistaken for a live one.
CREATE VIEW impact_ro.deadline_tasks WITH (security_barrier) AS
SELECT
  t."assessmentId",
  to_char(t."dueDate", 'YYYY-MM-DD') AS "dueDate",
  impact_ro.word('status', t.status) AS status,
  (t."mergedIntoId" IS NOT NULL) AS merged,
  (t."reviewStatus" IS NOT DISTINCT FROM 'pending') AS "awaitingReview",
  -- The title is matched here and never returned.
  (t.title ~* '(government|public entity|tort)[a-z ]* claim|notice of claim|claim notice|768\.28|911\.2') AS "governmentNotice"
FROM public.case_tasks t
WHERE t."dueDate" IS NOT NULL
  AND (t."deadlineType" = 'sol' OR t."taskType" = 'statute'
       OR t.title ~* '(government|public entity|tort)[a-z ]* claim|notice of claim|claim notice|768\.28|911\.2');

CREATE VIEW impact_ro.leads AS
SELECT
  l."assessmentId",
  impact_ro.word('status', l.status) AS status,
  impact_ro.word('status', l."lifecycleState") AS "lifecycleState"
FROM public.lead_submissions l;

-- Cases the software itself recorded as turned away for an expired deadline.
CREATE VIEW impact_ro.deadline_rejections WITH (security_barrier) AS
SELECT DISTINCT r."assessmentId"
FROM public.routing_analytics r
WHERE r."eventData" ~* 'statute.of.limitations.(has.)?expired';

-- Unfinished intakes that never became a case. Someone wrongly shown "expired"
-- may have stopped here, and appears nowhere else.
CREATE VIEW impact_ro.unfinished_intakes WITH (security_barrier) AS
SELECT i.id, impact_ro.word('state', i."venueState") AS "venueState", impact_ro.deadline_facts('intake', i."formSnapshot") AS facts
FROM public.intake_leads i
WHERE i."assessmentId" IS NULL;

-- No password yet, so nobody can log in until the owner sets one.
CREATE ROLE impact_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT
  CONNECTION LIMIT 2
  VALID UNTIL :'valid_until';
ALTER ROLE impact_reader SET default_transaction_read_only = on;
ALTER ROLE impact_reader SET statement_timeout = '10s';
ALTER ROLE impact_reader SET lock_timeout = '1s';
ALTER ROLE impact_reader SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE impact_reader SET search_path = impact_ro;
DO $$ BEGIN
  IF current_setting('server_version_num')::int >= 140000 THEN
    ALTER ROLE impact_reader SET idle_session_timeout = '5min';
  END IF;
END $$;

GRANT USAGE ON SCHEMA impact_ro TO impact_reader;
GRANT EXECUTE ON FUNCTION impact_ro.word(text, text), impact_ro.deadline_facts(text, text) TO impact_reader;
GRANT SELECT ON impact_ro.cases, impact_ro.deadline_tasks, impact_ro.leads, impact_ro.deadline_rejections,
  impact_ro.unfinished_intakes TO impact_reader;

COMMIT;
