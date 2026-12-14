import { templateStaffSql } from "./shared.ts";

/** Persistent, staff-only CRM. Archives retain history; writes use optimistic versions. */
export function flowdeskSql(ownerEmail: string) {
  return `begin;
select pg_catalog.pg_advisory_xact_lock(1988073109, 20);
${templateStaffSql(ownerEmail)}
create table if not exists public.flowdesk_contacts (
  id uuid primary key,
  full_name text not null check (char_length(full_name) between 1 and 120),
  company text not null default '' check (char_length(company) <= 160),
  email text not null default '' check (char_length(email) <= 254),
  phone text not null default '' check (char_length(phone) <= 40),
  notes text not null default '' check (char_length(notes) <= 4000),
  version integer not null default 1 check (version > 0),
  archived boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.flowdesk_deals (
  id uuid primary key,
  contact_id uuid not null references public.flowdesk_contacts(id),
  title text not null check (char_length(title) between 1 and 160),
  value_tzs bigint not null check (value_tzs between 0 and 1000000000000),
  stage text not null check (stage in ('new','qualified','proposal','won','lost')),
  next_follow_up date,
  notes text not null default '' check (char_length(notes) <= 4000),
  version integer not null default 1 check (version > 0),
  archived boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists flowdesk_deals_contact_idx on public.flowdesk_deals(contact_id);
create index if not exists flowdesk_deals_stage_idx on public.flowdesk_deals(stage, archived);
alter table public.flowdesk_contacts enable row level security;
alter table public.flowdesk_deals enable row level security;
revoke all on public.flowdesk_contacts, public.flowdesk_deals from public, anon, authenticated;
revoke all (id,full_name,company,email,phone,notes,version,archived,created_at,updated_at)
  on public.flowdesk_contacts from public, anon, authenticated;
revoke all (id,contact_id,title,value_tzs,stage,next_follow_up,notes,version,archived,created_at,updated_at)
  on public.flowdesk_deals from public, anon, authenticated;
grant select on public.flowdesk_contacts, public.flowdesk_deals to authenticated;
do $policies$ begin
  if not exists(select 1 from pg_catalog.pg_policies where schemaname='public' and tablename='flowdesk_contacts' and policyname='flowdesk_staff_read') then
    create policy flowdesk_staff_read on public.flowdesk_contacts for select to authenticated using (public.kikoa_is_staff());
  end if;
  if not exists(select 1 from pg_catalog.pg_policies where schemaname='public' and tablename='flowdesk_deals' and policyname='flowdesk_staff_read') then
    create policy flowdesk_staff_read on public.flowdesk_deals for select to authenticated using (public.kikoa_is_staff());
  end if;
end $policies$;
alter policy flowdesk_staff_read on public.flowdesk_contacts to authenticated using (public.kikoa_is_staff());
alter policy flowdesk_staff_read on public.flowdesk_deals to authenticated using (public.kikoa_is_staff());

create or replace function public.flowdesk_save_contact(p_id uuid,p_full_name text,p_company text,p_email text,
  p_phone text,p_notes text,p_expected_version integer) returns jsonb
language plpgsql security definer set search_path='' as $fn$
declare
  v_name text:=trim(p_full_name); v_company text:=trim(coalesce(p_company,''));
  v_email text:=lower(trim(coalesce(p_email,''))); v_phone text:=trim(coalesce(p_phone,''));
  v_notes text:=coalesce(p_notes,''); item public.flowdesk_contacts%rowtype;
  same_payload boolean;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode='42501',message='Staff access required'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<0 or v_name is null
    or char_length(v_name) not between 1 and 120 or char_length(v_company)>160 or char_length(v_phone)>40
    or char_length(v_notes)>4000 or char_length(v_email)>254
    or (v_email<>'' and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then
    raise exception using errcode='22023',message='Invalid contact details';
  end if;
  select * into item from public.flowdesk_contacts where id=p_id for update;
  if not found then
    if p_expected_version<>0 then raise exception using errcode='40001',message='Contact changed. Refresh and try again.'; end if;
    insert into public.flowdesk_contacts(id,full_name,company,email,phone,notes)
      values(p_id,v_name,v_company,v_email,v_phone,v_notes) on conflict(id) do nothing;
    select * into item from public.flowdesk_contacts where id=p_id for update;
  end if;
  if not found or item.archived then raise exception using errcode='22023',message='Contact is unavailable'; end if;
  same_payload:=item.full_name=v_name and item.company=v_company and item.email=v_email and item.phone=v_phone and item.notes=v_notes;
  if same_payload and (item.version=p_expected_version or item.version=p_expected_version+1) then return to_jsonb(item); end if;
  if item.version<>p_expected_version then raise exception using errcode='40001',message='Contact changed. Refresh and try again.'; end if;
  update public.flowdesk_contacts set full_name=v_name,company=v_company,email=v_email,phone=v_phone,
    notes=v_notes,version=version+1,updated_at=now() where id=p_id returning * into item;
  return to_jsonb(item);
end $fn$;

create or replace function public.flowdesk_save_deal(p_id uuid,p_contact_id uuid,p_title text,p_value_tzs bigint,
  p_stage text,p_next_follow_up date,p_notes text,p_expected_version integer) returns jsonb
language plpgsql security definer set search_path='' as $fn$
declare v_title text:=trim(p_title); v_notes text:=coalesce(p_notes,''); item public.flowdesk_deals%rowtype; same_payload boolean;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode='42501',message='Staff access required'; end if;
  if p_id is null or p_contact_id is null or p_expected_version is null or p_expected_version<0 or v_title is null
    or char_length(v_title) not between 1 and 160 or p_value_tzs is null or p_value_tzs not between 0 and 1000000000000
    or p_stage is null or p_stage not in ('new','qualified','proposal','won','lost') or char_length(v_notes)>4000
    or (p_next_follow_up is not null and not isfinite(p_next_follow_up)) then
    raise exception using errcode='22023',message='Invalid deal details';
  end if;
  perform 1 from public.flowdesk_contacts where id=p_contact_id and not archived for share;
  if not found then raise exception using errcode='22023',message='Choose an active contact'; end if;
  select * into item from public.flowdesk_deals where id=p_id for update;
  if not found then
    if p_expected_version<>0 then raise exception using errcode='40001',message='Deal changed. Refresh and try again.'; end if;
    insert into public.flowdesk_deals(id,contact_id,title,value_tzs,stage,next_follow_up,notes)
      values(p_id,p_contact_id,v_title,p_value_tzs,p_stage,p_next_follow_up,v_notes) on conflict(id) do nothing;
    select * into item from public.flowdesk_deals where id=p_id for update;
  end if;
  if not found or item.archived then raise exception using errcode='22023',message='Deal is unavailable'; end if;
  same_payload:=item.contact_id=p_contact_id and item.title=v_title and item.value_tzs=p_value_tzs and item.stage=p_stage
    and item.next_follow_up is not distinct from p_next_follow_up and item.notes=v_notes;
  if same_payload and (item.version=p_expected_version or item.version=p_expected_version+1) then return to_jsonb(item); end if;
  if item.version<>p_expected_version then raise exception using errcode='40001',message='Deal changed. Refresh and try again.'; end if;
  update public.flowdesk_deals set contact_id=p_contact_id,title=v_title,value_tzs=p_value_tzs,stage=p_stage,
    next_follow_up=p_next_follow_up,notes=v_notes,version=version+1,updated_at=now() where id=p_id returning * into item;
  return to_jsonb(item);
end $fn$;

create or replace function public.flowdesk_archive_contact(p_id uuid,p_expected_version integer) returns uuid
language plpgsql security definer set search_path='' as $fn$
declare item public.flowdesk_contacts%rowtype;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode='42501',message='Staff access required'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='Invalid contact'; end if;
  select * into item from public.flowdesk_contacts where id=p_id for update;
  if not found then raise exception using errcode='22023',message='Contact is unavailable'; end if;
  if item.archived and item.version=p_expected_version+1 then return p_id; end if;
  if item.archived or item.version<>p_expected_version then raise exception using errcode='40001',message='Contact changed. Refresh and try again.'; end if;
  if exists(select 1 from public.flowdesk_deals where contact_id=p_id and not archived) then
    raise exception using errcode='22023',message='Archive this contact''s deals first';
  end if;
  update public.flowdesk_contacts set archived=true,version=version+1,updated_at=now() where id=p_id;
  return p_id;
end $fn$;

create or replace function public.flowdesk_archive_deal(p_id uuid,p_expected_version integer) returns uuid
language plpgsql security definer set search_path='' as $fn$
declare item public.flowdesk_deals%rowtype;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode='42501',message='Staff access required'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='Invalid deal'; end if;
  select * into item from public.flowdesk_deals where id=p_id for update;
  if not found then raise exception using errcode='22023',message='Deal is unavailable'; end if;
  if item.archived and item.version=p_expected_version+1 then return p_id; end if;
  if item.archived or item.version<>p_expected_version then raise exception using errcode='40001',message='Deal changed. Refresh and try again.'; end if;
  update public.flowdesk_deals set archived=true,version=version+1,updated_at=now() where id=p_id;
  return p_id;
end $fn$;
revoke all on function public.flowdesk_save_contact(uuid,text,text,text,text,text,integer),
  public.flowdesk_save_deal(uuid,uuid,text,bigint,text,date,text,integer),
  public.flowdesk_archive_contact(uuid,integer),public.flowdesk_archive_deal(uuid,integer) from public, anon, authenticated;
grant execute on function public.flowdesk_save_contact(uuid,text,text,text,text,text,integer),
  public.flowdesk_save_deal(uuid,uuid,text,bigint,text,date,text,integer),
  public.flowdesk_archive_contact(uuid,integer),public.flowdesk_archive_deal(uuid,integer) to authenticated;
notify pgrst,'reload schema';
commit;
`;
}
