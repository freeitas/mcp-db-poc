-- Part 1: database-level security for the agent role.
-- Every layer here holds even if the MCP server's own checks are bypassed.

-- 1. Dedicated login role, own connection budget, read-only by default, short timeouts.
--    Dev-only password; use a secret manager outside this POC.
CREATE ROLE agent_reader LOGIN PASSWORD 'agent_reader_dev'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 5;
ALTER ROLE agent_reader SET default_transaction_read_only = on;
ALTER ROLE agent_reader SET statement_timeout = '5s';
ALTER ROLE agent_reader SET idle_in_transaction_session_timeout = '10s';

-- 2. Least privilege: connect to this DB only, no object creation anywhere.
REVOKE ALL ON DATABASE poc FROM PUBLIC;
GRANT CONNECT ON DATABASE poc TO agent_reader;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO agent_reader;

-- 3. Allowlist: SELECT only, only on these tables. Anything not listed (api_keys,
--    app_users, any future table) is denied by default.
GRANT SELECT ON clients, sites, rum_metrics TO agent_reader;
-- Column-level grant: phone is not readable at all.
GRANT SELECT (id, client_id, name, email) ON client_contacts TO agent_reader;

-- 4. Row-level security: the MCP server sets app.client_id per transaction
--    ('*' = internal team). Unset or empty -> no rows.
CREATE FUNCTION agent_can_see(cid int) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.client_id', true), '') = '*'
      OR cid::text = current_setting('app.client_id', true)
$$;

ALTER TABLE clients         ENABLE ROW LEVEL SECURITY;
ALTER TABLE sites           ENABLE ROW LEVEL SECURITY;
ALTER TABLE rum_metrics     ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY agent_clients  ON clients         FOR SELECT TO agent_reader USING (agent_can_see(id));
CREATE POLICY agent_sites    ON sites           FOR SELECT TO agent_reader USING (agent_can_see(client_id));
CREATE POLICY agent_metrics  ON rum_metrics     FOR SELECT TO agent_reader USING (agent_can_see(client_id));
CREATE POLICY agent_contacts ON client_contacts FOR SELECT TO agent_reader USING (agent_can_see(client_id));
-- Owner roles bypass RLS (no FORCE), so the app keeps working unchanged.

-- 5. Stop the agent from switching tenant inside a query, e.g.
--    SELECT set_config('app.client_id', '2', true), * FROM rum_metrics
--    (SET is a separate statement, which the server never lets through.)
REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC;

-- 6. No dangerous built-ins (file access, sleeping, killing backends).
REVOKE EXECUTE ON FUNCTION pg_catalog.pg_sleep(double precision) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.pg_terminate_backend(int, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.pg_cancel_backend(int) FROM PUBLIC;
