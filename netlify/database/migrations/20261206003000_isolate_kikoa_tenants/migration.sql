-- The managed connection can use a role that bypasses RLS. Request transactions
-- switch to this non-login role; background/maintenance still uses the managed role.
DO $kikoa$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kikoa_tenant_v1') THEN
    CREATE ROLE kikoa_tenant_v1 NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kikoa_tenant_v1' AND
       (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
    RAISE EXCEPTION 'kikoa_tenant_v1 must be an unprivileged non-login role';
  END IF;
END
$kikoa$;
GRANT kikoa_tenant_v1 TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO kikoa_tenant_v1;
DO $kikoa_grants$
DECLARE app_table record;
BEGIN
  FOR app_table IN SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relrowsecurity AND c.relforcerowsecurity
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO kikoa_tenant_v1', app_table.relname);
  END LOOP;
END
$kikoa_grants$;
