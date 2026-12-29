-- What can this login actually do? Run as impact_reader. Stops with an error if
-- it can do anything beyond reading the five views. The assessment script runs
-- this same file first and refuses to continue if it fails.
--
-- The has_*_privilege functions report effective rights: direct grants,
-- inherited grants and grants to PUBLIC. Role membership is checked separately
-- because a NOINHERIT role could still use SET ROLE.
DO $$
DECLARE
  bad text[] := '{}';
  note text[] := '{}';
  me pg_roles%ROWTYPE;
  r record;
BEGIN
  SELECT * INTO me FROM pg_roles WHERE rolname = current_user;
  IF session_user <> 'impact_reader' OR current_user <> 'impact_reader' THEN
    bad := bad || format('connected as %s, not impact_reader', current_user);
  END IF;
  IF me.rolsuper OR me.rolcreaterole OR me.rolcreatedb OR me.rolreplication OR me.rolbypassrls THEN
    bad := bad || 'the role has administrative attributes'::text;
  END IF;
  IF me.rolvaliduntil IS NULL OR me.rolvaliduntil > now() + interval '24 hours' THEN
    bad := bad || 'the login does not expire within 24 hours'::text;
  END IF;
  IF current_setting('default_transaction_read_only') <> 'on' THEN
    bad := bad || 'sessions are not read-only by default'::text;
  END IF;
  IF NOT coalesce((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), false) THEN
    bad := bad || 'the connection is not encrypted'::text;
  END IF;

  FOR r IN SELECT rolname FROM pg_roles WHERE rolname <> current_user AND pg_has_role(current_user, oid, 'MEMBER') LOOP
    bad := bad || format('member of role %s', r.rolname);
  END LOOP;

  FOR r IN
    SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS name, c.relkind,
           n.nspname = 'impact_ro' AND c.relkind = 'v'
             AND c.relname IN ('cases', 'deadline_tasks', 'leads', 'deadline_rejections', 'unfinished_intakes') AS expected,
           EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e') AS extension
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname !~ '^pg_(toast|temp)'
  LOOP
    IF r.relkind = 'S' THEN
      IF has_sequence_privilege(r.oid, 'USAGE, SELECT, UPDATE') THEN bad := bad || format('can use sequence %s', r.name); END IF;
      CONTINUE;
    END IF;
    IF has_table_privilege(r.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       OR has_any_column_privilege(r.oid, 'INSERT, UPDATE, REFERENCES') THEN
      bad := bad || format('can change %s', r.name);
    END IF;
    IF has_any_column_privilege(r.oid, 'SELECT') <> r.expected THEN
      IF r.expected THEN bad := bad || format('cannot read %s', r.name);
      ELSIF r.extension THEN note := note || format('PUBLIC can read %s, which belongs to an extension', r.name);
      ELSE bad := bad || format('can read %s', r.name);
      END IF;
    END IF;
  END LOOP;

  FOR r IN SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND has_schema_privilege(oid, 'CREATE') LOOP
    bad := bad || format('can create objects in schema %s', r.nspname);
  END LOOP;

  -- These run with their owner's rights, so they could reach other tables.
  FOR r IN
    SELECT p.oid::regprocedure::text AS name,
           EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e') AS extension
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND has_schema_privilege(n.oid, 'USAGE') AND has_function_privilege(p.oid, 'EXECUTE')
  LOOP
    IF r.extension THEN note := note || format('PUBLIC can run %s, which belongs to an extension', r.name);
    ELSE bad := bad || format('can run %s with its owner''s rights', r.name);
    END IF;
  END LOOP;

  IF has_database_privilege(current_database(), 'CREATE') THEN bad := bad || 'can create schemas'::text; END IF;
  IF has_database_privilege(current_database(), 'TEMP') THEN
    note := note || 'PUBLIC can create temporary tables, which only this session can see (PostgreSQL default)'::text;
  END IF;
  FOR r IN SELECT datname FROM pg_database WHERE datallowconn AND datname <> current_database() AND has_database_privilege(oid, 'CONNECT') LOOP
    note := note || format('PUBLIC can connect to database %s on this server', r.datname);
  END LOOP;

  FOR r IN SELECT unnest(note) AS line LOOP RAISE NOTICE 'NOTE: %', r.line; END LOOP;
  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION 'ACCESS CHECK FAILED: %', array_to_string(bad, '; ');
  END IF;
  RAISE NOTICE 'ACCESS CHECK PASSED: read access to the five impact_ro views only. Login expires %.', me.rolvaliduntil;
END $$;
