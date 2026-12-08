import { templateStaffSql } from "./shared.ts";

/** Stock changes are atomic journal entries. Existing movements cannot be rewritten. */
export function stockroomSql(ownerEmail: string) {
  return `begin;
select pg_catalog.pg_advisory_xact_lock(1988073109, 21);
${templateStaffSql(ownerEmail)}
create table if not exists public.stockroom_items (
  id uuid primary key,
  sku text not null unique check (sku ~ '^[A-Z0-9][A-Z0-9_-]{0,39}$'),
  name text not null check (char_length(name) between 1 and 160),
  quantity bigint not null default 0 check (quantity between 0 and 1000000000),
  reorder_level bigint not null default 0 check (reorder_level between 0 and 1000000000),
  unit_cost_tzs bigint not null default 0 check (unit_cost_tzs between 0 and 1000000000000),
  version integer not null default 1 check (version > 0),
  archived boolean not null default false,
  created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
create table if not exists public.stockroom_movements (
  id uuid primary key,
  item_id uuid not null references public.stockroom_items(id),
  delta bigint not null check (delta between -1000000000 and 1000000000 and delta<>0),
  reason text not null check (char_length(reason) between 3 and 500),
  quantity_after bigint not null check (quantity_after between 0 and 1000000000),
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists stockroom_movements_item_idx on public.stockroom_movements(item_id,created_at desc);
alter table public.stockroom_items enable row level security;
alter table public.stockroom_movements enable row level security;
revoke all on public.stockroom_items,public.stockroom_movements from public,anon,authenticated;
revoke all (id,sku,name,quantity,reorder_level,unit_cost_tzs,version,archived,created_at,updated_at)
  on public.stockroom_items from public,anon,authenticated;
revoke all (id,item_id,delta,reason,quantity_after,created_by,created_at)
  on public.stockroom_movements from public,anon,authenticated;
grant select on public.stockroom_items,public.stockroom_movements to authenticated;
do $policies$ begin
  if not exists(select 1 from pg_catalog.pg_policies where schemaname='public' and tablename='stockroom_items' and policyname='stockroom_staff_read') then
    create policy stockroom_staff_read on public.stockroom_items for select to authenticated using (public.kikoa_is_staff());
  end if;
  if not exists(select 1 from pg_catalog.pg_policies where schemaname='public' and tablename='stockroom_movements' and policyname='stockroom_staff_read') then
    create policy stockroom_staff_read on public.stockroom_movements for select to authenticated using (public.kikoa_is_staff());
  end if;
end $policies$;
alter policy stockroom_staff_read on public.stockroom_items to authenticated using (public.kikoa_is_staff());
alter policy stockroom_staff_read on public.stockroom_movements to authenticated using (public.kikoa_is_staff());

create or replace function public.stockroom_immutable_movement() returns trigger
language plpgsql set search_path='' as $fn$
begin raise exception using errcode='55000',message='Stock movements are append-only. Record a correcting movement.'; end $fn$;
do $journal$ begin
  if not exists(select 1 from pg_catalog.pg_trigger where tgrelid='public.stockroom_movements'::regclass and tgname='stockroom_journal_immutable') then
    create trigger stockroom_journal_immutable before update or delete on public.stockroom_movements
      for each row execute function public.stockroom_immutable_movement();
  end if;
end $journal$;
revoke all on function public.stockroom_immutable_movement() from public,anon,authenticated;

create or replace function public.stockroom_save_item(p_id uuid,p_sku text,p_name text,p_reorder_level bigint,
  p_unit_cost_tzs bigint,p_expected_version integer) returns jsonb
language plpgsql security definer set search_path='' as $fn$
declare v_sku text:=upper(trim(p_sku)); v_name text:=trim(p_name); item public.stockroom_items%rowtype; same_payload boolean;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode='42501',message='Staff access required'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<0 or v_sku is null
    or v_sku !~ '^[A-Z0-9][A-Z0-9_-]{0,39}$' or v_name is null or char_length(v_name) not between 1 and 160
    or p_reorder_level is null or p_reorder_level not between 0 and 1000000000
    or p_unit_cost_tzs is null or p_unit_cost_tzs not between 0 and 1000000000000 then
    raise exception using errcode='22023',message='Invalid item details';
  end if;
  select * into item from public.stockroom_items where id=p_id for update;
  if not found then
    if p_expected_version<>0 then raise exception using errcode='40001',message='Item changed. Refresh and try again.'; end if;
    insert into public.stockroom_items(id,sku,name,reorder_level,unit_cost_tzs)
      values(p_id,v_sku,v_name,p_reorder_level,p_unit_cost_tzs) on conflict(id) do nothing;
    select * into item from public.stockroom_items where id=p_id for update;
  end if;
  if not found or item.archived then raise exception using errcode='22023',message='Item is unavailable'; end if;
  same_payload:=item.sku=v_sku and item.name=v_name and item.reorder_level=p_reorder_level and item.unit_cost_tzs=p_unit_cost_tzs;
  if same_payload and (item.version=p_expected_version or item.version=p_expected_version+1) then return to_jsonb(item); end if;
  if item.version<>p_expected_version then raise exception using errcode='40001',message='Item changed. Refresh and try again.'; end if;
  update public.stockroom_items set sku=v_sku,name=v_name,reorder_level=p_reorder_level,unit_cost_tzs=p_unit_cost_tzs,
    version=version+1,updated_at=now() where id=p_id returning * into item;
  return to_jsonb(item);
end $fn$;

create or replace function public.stockroom_move(p_id uuid,p_item_id uuid,p_delta bigint,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $fn$
declare
  v_reason text:=trim(p_reason); actor uuid:=auth.uid();
  item public.stockroom_items%rowtype; movement public.stockroom_movements%rowtype; new_quantity bigint;
begin
  if public.kikoa_is_staff() is not true or actor is null then raise exception using errcode='42501',message='Staff access required'; end if;
  if p_id is null or p_item_id is null or p_delta is null or p_delta=0 or p_delta not between -1000000000 and 1000000000
    or v_reason is null or char_length(v_reason) not between 3 and 500 then
    raise exception using errcode='22023',message='Invalid stock movement';
  end if;
  -- Replay before checking current item state, including after it has been archived.
  select * into movement from public.stockroom_movements where id=p_id;
  if found then
    if movement.item_id<>p_item_id or movement.delta<>p_delta or movement.reason<>v_reason or movement.created_by<>actor then
      raise exception using errcode='22023',message='Movement reference already has different details';
    end if;
    return to_jsonb(movement);
  end if;
  select * into item from public.stockroom_items where id=p_item_id for update;
  if not found then raise exception using errcode='22023',message='Item is unavailable'; end if;
  -- An identical concurrent call may have committed while this call waited for the item lock.
  select * into movement from public.stockroom_movements where id=p_id;
  if found then
    if movement.item_id<>p_item_id or movement.delta<>p_delta or movement.reason<>v_reason or movement.created_by<>actor then
      raise exception using errcode='22023',message='Movement reference already has different details';
    end if;
    return to_jsonb(movement);
  end if;
  if item.archived then raise exception using errcode='22023',message='Archived items cannot receive stock movements'; end if;
  new_quantity:=item.quantity+p_delta;
  if new_quantity<0 then raise exception using errcode='22023',message='Not enough stock for this movement'; end if;
  if new_quantity>1000000000 then raise exception using errcode='22023',message='Stock quantity exceeds the item limit'; end if;
  insert into public.stockroom_movements(id,item_id,delta,reason,quantity_after,created_by)
    values(p_id,p_item_id,p_delta,v_reason,new_quantity,actor) on conflict(id) do nothing returning * into movement;
  if not found then
    select * into movement from public.stockroom_movements where id=p_id;
    if not found or movement.item_id<>p_item_id or movement.delta<>p_delta or movement.reason<>v_reason or movement.created_by<>actor then
      raise exception using errcode='22023',message='Movement reference already has different details';
    end if;
    return to_jsonb(movement);
  end if;
  update public.stockroom_items set quantity=new_quantity,version=version+1,updated_at=now() where id=p_item_id;
  return to_jsonb(movement);
end $fn$;

create or replace function public.stockroom_archive_item(p_id uuid,p_expected_version integer) returns uuid
language plpgsql security definer set search_path='' as $fn$
declare item public.stockroom_items%rowtype;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode='42501',message='Staff access required'; end if;
  if p_id is null or p_expected_version is null or p_expected_version<1 then raise exception using errcode='22023',message='Invalid item'; end if;
  select * into item from public.stockroom_items where id=p_id for update;
  if not found then raise exception using errcode='22023',message='Item is unavailable'; end if;
  if item.archived and item.version=p_expected_version+1 then return p_id; end if;
  if item.archived or item.version<>p_expected_version then raise exception using errcode='40001',message='Item changed. Refresh and try again.'; end if;
  if item.quantity<>0 then raise exception using errcode='22023',message='Only items with zero stock can be archived'; end if;
  update public.stockroom_items set archived=true,version=version+1,updated_at=now() where id=p_id;
  return p_id;
end $fn$;
revoke all on function public.stockroom_save_item(uuid,text,text,bigint,bigint,integer),
  public.stockroom_move(uuid,uuid,bigint,text),public.stockroom_archive_item(uuid,integer) from public,anon,authenticated;
grant execute on function public.stockroom_save_item(uuid,text,text,bigint,bigint,integer),
  public.stockroom_move(uuid,uuid,bigint,text),public.stockroom_archive_item(uuid,integer) to authenticated;
notify pgrst,'reload schema';
commit;
`;
}
