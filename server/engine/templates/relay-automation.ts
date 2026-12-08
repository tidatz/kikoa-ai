export const RELAY_CRON_PATH = "supabase/optional/relay_cron.sql";

/** Kept separate so the real PostgreSQL worker can be tested without installing pg_cron. */
export const RELAY_CRON_WORKER_SQL = String.raw`
do $relay_worker_guard$
begin
  if current_user <> 'postgres' then
    raise exception using errcode='42501', message='Only the database owner may install Relay automation';
  end if;
  if exists(select 1 from pg_namespace n join pg_roles r on r.oid=n.nspowner
    where n.nspname='kikoa_relay_private' and r.rolname<>'postgres') then
    raise exception using errcode='42501', message='Relay private schema is not owned by postgres';
  end if;
end;
$relay_worker_guard$;
create schema if not exists kikoa_relay_private authorization postgres;
revoke all on schema kikoa_relay_private from public, anon, authenticated;
create table if not exists kikoa_relay_private.automation_batches (
  id uuid primary key default gen_random_uuid(),
  delegated_owner_id uuid not null,
  executed_at timestamptz not null default now(),
  results jsonb not null check (jsonb_typeof(results)='array')
);
alter table kikoa_relay_private.automation_batches enable row level security;
drop policy if exists relay_automation_database_owner on kikoa_relay_private.automation_batches;
create policy relay_automation_database_owner on kikoa_relay_private.automation_batches to postgres using(true) with check(true);
revoke all on kikoa_relay_private.automation_batches from public, anon, authenticated;

create or replace function kikoa_relay_private.run_due() returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='5s' as $relay_worker$
declare
  v_owner uuid;
  v_previous_sub text := current_setting('request.jwt.claim.sub',true);
  v_previous_claims text := current_setting('request.jwt.claims',true);
  v_results jsonb;
begin
  -- EXECUTE is granted only to postgres. No browser role can select an identity.
  -- The owner is derived from private membership and revalidated on every tick.
  select s.user_id into v_owner from public.kikoa_staff s join auth.users u on u.id=s.user_id
    where s.role='owner' and u.email_confirmed_at is not null;
  if v_owner is null then
    raise exception using errcode='42501', message='Relay automation needs a confirmed workspace owner';
  end if;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated')::text,true);
  v_results := public.relay_run_due(10);
  perform set_config('request.jwt.claim.sub',coalesce(v_previous_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(v_previous_claims,''),true);
  -- Record the database automation delegation separately from interactive staff actions.
  -- Empty ticks add no application audit rows.
  if jsonb_array_length(v_results)>0 then
    insert into kikoa_relay_private.automation_batches(delegated_owner_id,results) values(v_owner,v_results);
  end if;
  return v_results;
exception when others then
  perform set_config('request.jwt.claim.sub',coalesce(v_previous_sub,''),true);
  perform set_config('request.jwt.claims',coalesce(v_previous_claims,''),true);
  raise;
end;
$relay_worker$;
revoke all on function kikoa_relay_private.run_due() from public, anon, authenticated;
grant usage on schema kikoa_relay_private to postgres;
grant execute on function kikoa_relay_private.run_due() to postgres;
-- service_role can bypass RLS, so remove its schema, table and function grants too.
do $relay_service_grants$
begin
  if exists(select 1 from pg_roles where rolname='service_role') then
    execute 'revoke all on schema kikoa_relay_private from service_role';
    execute 'revoke all on kikoa_relay_private.automation_batches from service_role';
    execute 'revoke all on function kikoa_relay_private.run_due() from service_role';
  end if;
end;
$relay_service_grants$;
`;

export const RELAY_CRON_OPTIONAL_SQL = String.raw`-- OPTIONAL: enables a real background database job only when the database owner runs this file.
-- This file is deliberately outside supabase/migrations. KIKOA must not apply it automatically.
-- Prerequisites: apply 0001_relay.sql, complete owner setup, and deliberately enable pg_cron
-- in the existing Supabase database. This script never installs an extension or provisions a service.
-- Review in a separate development database first. No hosted job was created by generating this template.
-- The job checks due workflows every five minutes, executes at most 10 workflows per tick,
-- and consolidates missed intervals. It only performs the existing database task/event actions.
-- The scheduler delegates to the currently confirmed workspace owner and records automation batches.
-- Revoking that owner's membership or confirmation makes future ticks fail without action effects.
-- References: https://supabase.com/docs/guides/cron/quickstart and https://github.com/citusdata/pg_cron

begin;
do $relay_cron_guard$
begin
  if current_user <> 'postgres' then
    raise exception using errcode='42501', message='Only postgres may activate Relay background automation';
  end if;
  if not exists(select 1 from pg_extension where extname='pg_cron')
    or to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception using errcode='55000', message='pg_cron is not available; enable it deliberately before running this optional file';
  end if;
  if to_regprocedure('public.relay_run_due(integer)') is null
    or to_regclass('public.kikoa_staff') is null then
    raise exception using errcode='55000', message='Apply the Relay migration before activating automation';
  end if;
  if not exists(select 1 from public.kikoa_staff s join auth.users u on u.id=s.user_id
    where s.role='owner' and u.email_confirmed_at is not null) then
    raise exception using errcode='42501', message='Complete confirmed workspace owner setup before activating automation';
  end if;
end;
$relay_cron_guard$;
` + RELAY_CRON_WORKER_SQL + String.raw`
do $relay_cron_schedule$
declare
  existing record;
  command_text text := 'SELECT kikoa_relay_private.run_due();';
begin
  select j.jobid,j.command,j.database,j.username into existing from cron.job j
    where j.jobname='kikoa-relay-due' and j.username=current_user;
  if found and (existing.command is distinct from command_text or existing.database is distinct from current_database()) then
    raise exception using errcode='55000', message='A different job already uses kikoa-relay-due; review it before changing anything';
  end if;
  perform cron.schedule('kikoa-relay-due','*/5 * * * *',command_text);
end;
$relay_cron_schedule$;
commit;

-- VERIFY after explicit activation, as postgres:
-- select jobid,schedule,command,active from cron.job where jobname='kikoa-relay-due' and username=current_user;
-- select * from cron.job_run_details where jobid=(select jobid from cron.job where jobname='kikoa-relay-due' and username=current_user) order by start_time desc limit 20;
-- select * from kikoa_relay_private.automation_batches order by executed_at desc limit 20;
-- pg_cron keeps job history in the existing database; review its storage and retention settings.
-- STOP (run separately only when you want to disable this optional automation):
-- select cron.unschedule('kikoa-relay-due');
-- Unscheduling leaves saved workflows, tasks, events and execution history intact.
`;
