/** Real database-only workflow actions. No external HTTP, messages or scheduled claims. */
export const RELAY_SQL = String.raw`
create table if not exists public.relay_workflows (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 160),
  steps jsonb not null check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) between 1 and 10),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.relay_runs (
  run_id uuid primary key,
  workflow_id uuid not null references public.relay_workflows(id),
  actor_id uuid not null,
  steps jsonb not null,
  status text not null check (status in ('running','succeeded','failed')),
  results jsonb not null default '[]'::jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create table if not exists public.relay_tasks (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.relay_runs(run_id),
  step_number integer not null check (step_number between 1 and 10),
  title text not null check (char_length(title) between 1 and 300),
  status text not null default 'open' check (status in ('open','done')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(run_id, step_number)
);
create table if not exists public.relay_events (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.relay_runs(run_id),
  step_number integer not null check (step_number between 1 and 10),
  message text not null check (char_length(message) between 1 and 300),
  created_at timestamptz not null default now(),
  unique(run_id, step_number)
);
create table if not exists public.relay_schedules (
  workflow_id uuid primary key references public.relay_workflows(id),
  every_minutes integer not null check (every_minutes between 1 and 10080),
  next_run_at timestamptz not null check (isfinite(next_run_at)),
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
create index if not exists relay_schedules_due_idx on public.relay_schedules(next_run_at) where enabled;
create index if not exists relay_runs_created_idx on public.relay_runs(created_at desc);
create index if not exists relay_runs_workflow_idx on public.relay_runs(workflow_id);
alter table public.relay_workflows enable row level security;
alter table public.relay_runs enable row level security;
alter table public.relay_tasks enable row level security;
alter table public.relay_events enable row level security;
alter table public.relay_schedules enable row level security;
drop policy if exists relay_workflows_database_owner on public.relay_workflows;
create policy relay_workflows_database_owner on public.relay_workflows to postgres using (true) with check (true);
drop policy if exists relay_runs_database_owner on public.relay_runs;
create policy relay_runs_database_owner on public.relay_runs to postgres using (true) with check (true);
drop policy if exists relay_tasks_database_owner on public.relay_tasks;
create policy relay_tasks_database_owner on public.relay_tasks to postgres using (true) with check (true);
drop policy if exists relay_events_database_owner on public.relay_events;
create policy relay_events_database_owner on public.relay_events to postgres using (true) with check (true);
drop policy if exists relay_schedules_database_owner on public.relay_schedules;
create policy relay_schedules_database_owner on public.relay_schedules to postgres using (true) with check (true);
revoke all on public.relay_workflows, public.relay_runs, public.relay_tasks, public.relay_events, public.relay_schedules from public, anon, authenticated;

create or replace function public.relay_save_workflow(p_id uuid, p_name text, p_steps jsonb, p_active boolean)
returns uuid language plpgsql security definer set search_path = '' as $fn$
declare
  v_id uuid := coalesce(p_id, gen_random_uuid());
  v_step jsonb;
  v_steps jsonb := '[]'::jsonb;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 2 and 160 or p_active is null
    or jsonb_typeof(p_steps) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Invalid workflow';
  end if;
  if jsonb_array_length(p_steps) not between 1 and 10 then
    raise exception using errcode = '22023', message = 'A workflow needs 1 to 10 actions';
  end if;
  for v_step in select value from jsonb_array_elements(p_steps) loop
    if jsonb_typeof(v_step) is distinct from 'object'
      or jsonb_typeof(v_step->'kind') is distinct from 'string'
      or jsonb_typeof(v_step->'text') is distinct from 'string'
      or v_step - 'kind' - 'text' <> '{}'::jsonb
      or v_step->>'kind' not in ('create_task','append_event')
      or char_length(btrim(v_step->>'text')) not between 1 and 300 then
      raise exception using errcode = '22023', message = 'Use create_task or append_event with text';
    end if;
    v_steps := v_steps || jsonb_build_array(jsonb_build_object('kind', v_step->>'kind', 'text', btrim(v_step->>'text')));
  end loop;
  insert into public.relay_workflows(id,name,steps,active) values(v_id,btrim(p_name),v_steps,p_active)
    on conflict(id) do update set name = excluded.name, steps = excluded.steps,
      active = excluded.active, updated_at = now();
  return v_id;
end;
$fn$;

create or replace function public.relay_run_workflow(p_workflow_id uuid, p_run_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  v_workflow public.relay_workflows%rowtype;
  v_run public.relay_runs%rowtype;
  v_step jsonb;
  v_step_number integer := 0;
  v_id uuid;
  v_results jsonb := '[]'::jsonb;
  v_error text;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  if p_workflow_id is null or p_run_id is null then raise exception using errcode = '22023', message = 'Run references are required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('relay.run:' || p_run_id::text, 0));
  select * into v_run from public.relay_runs where run_id = p_run_id;
  if found then
    if v_run.workflow_id <> p_workflow_id then
      raise exception using errcode = '22023', message = 'Run reference belongs to another workflow';
    end if;
    return jsonb_build_object('run_id', v_run.run_id, 'workflow_id', v_run.workflow_id,
      'status', v_run.status, 'results', v_run.results, 'error_code', v_run.error_code);
  end if;
  select * into v_workflow from public.relay_workflows where id = p_workflow_id and active for share;
  if not found then raise exception using errcode = '22023', message = 'Active workflow not found'; end if;
  insert into public.relay_runs(run_id,workflow_id,actor_id,steps,status)
    values(p_run_id,p_workflow_id,auth.uid(),v_workflow.steps,'running');
  -- A subtransaction makes action effects atomic while retaining a failed run receipt.
  begin
    for v_step in select value from jsonb_array_elements(v_workflow.steps) loop
      v_step_number := v_step_number + 1;
      v_id := gen_random_uuid();
      if v_step->>'kind' = 'create_task' then
        insert into public.relay_tasks(id,run_id,step_number,title) values(v_id,p_run_id,v_step_number,v_step->>'text');
      elsif v_step->>'kind' = 'append_event' then
        insert into public.relay_events(id,run_id,step_number,message) values(v_id,p_run_id,v_step_number,v_step->>'text');
      else raise exception using errcode = '22023', message = 'Unsupported workflow action';
      end if;
      v_results := v_results || jsonb_build_array(jsonb_build_object('step',v_step_number,'kind',v_step->>'kind','id',v_id));
    end loop;
    update public.relay_runs set status = 'succeeded', results = v_results, completed_at = now() where run_id = p_run_id;
  exception when others then
    get stacked diagnostics v_error = returned_sqlstate;
    update public.relay_runs set status = 'failed', results = '[]'::jsonb, error_code = v_error, completed_at = now() where run_id = p_run_id;
  end;
  select * into v_run from public.relay_runs where run_id = p_run_id;
  return jsonb_build_object('run_id',v_run.run_id,'workflow_id',v_run.workflow_id,
    'status',v_run.status,'results',v_run.results,'error_code',v_run.error_code);
end;
$fn$;

create or replace function public.relay_set_task_status(p_id uuid, p_status text)
returns text language plpgsql security definer set search_path = '' as $fn$
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  if p_status is null or p_status not in ('open','done') then
    raise exception using errcode = '22023', message = 'Invalid task status';
  end if;
  update public.relay_tasks set status = p_status, updated_at = now() where id = p_id;
  if not found then raise exception using errcode = '22023', message = 'Task not found'; end if;
  return p_status;
end;
$fn$;

create or replace function public.relay_save_schedule(p_workflow_id uuid, p_every_minutes integer, p_next_run_at timestamptz, p_enabled boolean)
returns uuid language plpgsql security definer set search_path = '' as $fn$
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  if p_workflow_id is null or p_every_minutes is null or p_every_minutes not between 1 and 10080
    or p_next_run_at is null or not isfinite(p_next_run_at) or p_enabled is null then
    raise exception using errcode = '22023', message = 'Invalid workflow schedule';
  end if;
  if not exists(select 1 from public.relay_workflows where id=p_workflow_id) then
    raise exception using errcode = '22023', message = 'Workflow not found';
  end if;
  insert into public.relay_schedules(workflow_id,every_minutes,next_run_at,enabled)
    values(p_workflow_id,p_every_minutes,p_next_run_at,p_enabled)
    on conflict(workflow_id) do update set every_minutes=excluded.every_minutes,
      next_run_at=excluded.next_run_at,enabled=excluded.enabled,updated_at=now();
  return p_workflow_id;
end;
$fn$;

-- This is a staff-triggered due-work executor, not an installed background scheduler.
create or replace function public.relay_run_due(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  v_schedule public.relay_schedules%rowtype;
  v_results jsonb := '[]'::jsonb;
  v_receipt jsonb;
  v_run_id uuid;
  v_now timestamptz := now();
  v_intervals bigint;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  if p_limit is null or p_limit not between 1 and 20 then raise exception using errcode = '22023', message = 'Choose 1 to 20 due workflows'; end if;
  for v_schedule in select s.* from public.relay_schedules s
    join public.relay_workflows w on w.id=s.workflow_id
    where s.enabled and w.active and s.next_run_at<=v_now
    order by s.next_run_at,s.workflow_id limit p_limit for update of s skip locked loop
    v_run_id := md5('relay.schedule:' || v_schedule.workflow_id::text || ':' || extract(epoch from v_schedule.next_run_at)::text)::uuid;
    v_receipt := public.relay_run_workflow(v_schedule.workflow_id,v_run_id);
    v_results := v_results || jsonb_build_array(v_receipt || jsonb_build_object('scheduled_for',v_schedule.next_run_at));
    -- Consolidate overdue intervals into one execution, then move to the next future slot.
    v_intervals := floor(extract(epoch from (v_now-v_schedule.next_run_at))/(v_schedule.every_minutes::bigint*60))::bigint+1;
    update public.relay_schedules set next_run_at=v_schedule.next_run_at
      + (v_intervals*v_schedule.every_minutes)*interval '1 minute',updated_at=now()
      where workflow_id=v_schedule.workflow_id;
  end loop;
  return v_results;
end;
$fn$;

create or replace function public.relay_snapshot() returns jsonb
language plpgsql stable security definer set search_path = '' as $fn$
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  return jsonb_build_object(
    'workflows', coalesce((select jsonb_agg(to_jsonb(w) order by w.name,w.id) from public.relay_workflows w),'[]'::jsonb),
    'runs', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc,r.run_id)
      from (select * from public.relay_runs order by created_at desc,run_id limit 100) r),'[]'::jsonb),
    'tasks', coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at desc,t.id)
      from (select * from public.relay_tasks order by created_at desc,id limit 100) t),'[]'::jsonb),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at desc,e.id)
      from (select * from public.relay_events order by created_at desc,id limit 100) e),'[]'::jsonb),
    'schedules', coalesce((select jsonb_agg(to_jsonb(s) order by s.next_run_at,s.workflow_id) from public.relay_schedules s),'[]'::jsonb));
end;
$fn$;
revoke all on function public.relay_save_workflow(uuid,text,jsonb,boolean), public.relay_run_workflow(uuid,uuid),
  public.relay_set_task_status(uuid,text), public.relay_snapshot(), public.relay_save_schedule(uuid,integer,timestamptz,boolean),
  public.relay_run_due(integer) from public, anon, authenticated;
grant execute on function public.relay_save_workflow(uuid,text,jsonb,boolean), public.relay_run_workflow(uuid,uuid),
  public.relay_set_task_status(uuid,text), public.relay_snapshot(), public.relay_save_schedule(uuid,integer,timestamptz,boolean),
  public.relay_run_due(integer) to authenticated;
`;
