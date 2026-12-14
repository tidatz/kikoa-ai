/** Applied only to the customer's chosen Supabase database, after the shared staff schema. */
export const SOKO_SQL = String.raw`
create table if not exists public.soko_products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 160),
  description text not null default '' check (char_length(description) <= 2000),
  price_tzs integer not null check (price_tzs between 1 and 1000000000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.soko_order_requests (
  request_id uuid primary key,
  customer_name text not null check (char_length(customer_name) between 2 and 120),
  email text not null check (char_length(email) between 3 and 254),
  request_payload jsonb not null,
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 20),
  total_tzs bigint not null check (total_tzs > 0),
  status text not null default 'pending' check (status in ('pending','accepted','declined','fulfilled','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.soko_order_status_events (
  id bigint generated always as identity primary key,
  request_id uuid not null references public.soko_order_requests(request_id),
  actor_id uuid not null,
  previous_status text not null,
  next_status text not null,
  created_at timestamptz not null default now()
);
create index if not exists soko_order_requests_created_idx on public.soko_order_requests(created_at desc);
create index if not exists soko_order_events_request_idx on public.soko_order_status_events(request_id);
alter table public.soko_products enable row level security;
alter table public.soko_order_requests enable row level security;
alter table public.soko_order_status_events enable row level security;
drop policy if exists soko_products_database_owner on public.soko_products;
create policy soko_products_database_owner on public.soko_products to postgres using (true) with check (true);
drop policy if exists soko_orders_database_owner on public.soko_order_requests;
create policy soko_orders_database_owner on public.soko_order_requests to postgres using (true) with check (true);
drop policy if exists soko_order_events_database_owner on public.soko_order_status_events;
create policy soko_order_events_database_owner on public.soko_order_status_events to postgres using (true) with check (true);
revoke all on public.soko_products, public.soko_order_requests, public.soko_order_status_events from public, anon, authenticated;
revoke all on sequence public.soko_order_status_events_id_seq from public, anon, authenticated;

create or replace function public.soko_catalog() returns jsonb
language sql stable security definer set search_path = '' as $fn$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name,
    'description', description, 'price_tzs', price_tzs) order by name, id), '[]'::jsonb)
  from public.soko_products where active;
$fn$;

create or replace function public.soko_request_order(p_request_id uuid, p_name text, p_email text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  v_name text := btrim(p_name);
  v_email text := lower(btrim(p_email));
  v_item jsonb;
  v_items jsonb;
  v_payload jsonb;
  v_snapshots jsonb := '[]'::jsonb;
  v_total bigint := 0;
  v_product public.soko_products%rowtype;
  v_order public.soko_order_requests%rowtype;
  v_quantity integer;
begin
  if p_request_id is null or v_name is null or char_length(v_name) not between 2 and 120
    or v_email is null or char_length(v_email) > 254
    or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'Invalid order request';
  end if;
  if jsonb_array_length(p_items) not between 1 and 20 then
    raise exception using errcode = '22023', message = 'Choose between 1 and 20 products';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or jsonb_typeof(v_item->'product_id') is distinct from 'string'
      or jsonb_typeof(v_item->'quantity') is distinct from 'number'
      or v_item - 'product_id' - 'quantity' <> '{}'::jsonb
      or (v_item->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or (v_item->>'quantity') !~ '^([1-9]|1[0-9]|20)$' then
      raise exception using errcode = '22023', message = 'Invalid order items';
    end if;
  end loop;
  if (select count(distinct (value->>'product_id')::uuid) from jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) then
    raise exception using errcode = '22023', message = 'Combine repeated products into one quantity';
  end if;
  select jsonb_agg(jsonb_build_object('product_id', (value->>'product_id')::uuid,
    'quantity', (value->>'quantity')::integer) order by (value->>'product_id')::uuid)
    into v_items from jsonb_array_elements(p_items);
  v_payload := jsonb_build_object('name', v_name, 'email', v_email, 'items', v_items);
  perform pg_advisory_xact_lock(hashtextextended('soko.order:' || p_request_id::text, 0));
  select * into v_order from public.soko_order_requests where request_id = p_request_id;
  if found then
    if v_order.request_payload is distinct from v_payload then
      raise exception using errcode = '22023', message = 'Request reference does not match these details';
    end if;
    return jsonb_build_object('request_id', v_order.request_id, 'total_tzs', v_order.total_tzs,
      'currency', 'TZS', 'status', v_order.status);
  end if;
  -- Lock in deterministic order: staff price changes cannot race the snapshot.
  for v_item in select value from jsonb_array_elements(v_items) loop
    select * into v_product from public.soko_products where id = (v_item->>'product_id')::uuid and active for share;
    if not found then raise exception using errcode = '22023', message = 'A selected product is unavailable'; end if;
    v_quantity := (v_item->>'quantity')::integer;
    v_total := v_total + v_product.price_tzs::bigint * v_quantity;
    v_snapshots := v_snapshots || jsonb_build_array(jsonb_build_object('product_id', v_product.id,
      'name', v_product.name, 'unit_price_tzs', v_product.price_tzs, 'quantity', v_quantity,
      'line_total_tzs', v_product.price_tzs::bigint * v_quantity));
  end loop;
  insert into public.soko_order_requests(request_id, customer_name, email, request_payload, items, total_tzs)
    values(p_request_id, v_name, v_email, v_payload, v_snapshots, v_total);
  return jsonb_build_object('request_id', p_request_id, 'total_tzs', v_total, 'currency', 'TZS', 'status', 'pending');
end;
$fn$;

create or replace function public.soko_save_product(p_id uuid, p_name text, p_description text, p_price_tzs integer, p_active boolean)
returns uuid language plpgsql security definer set search_path = '' as $fn$
declare v_id uuid := coalesce(p_id, gen_random_uuid());
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 160
    or p_description is null or char_length(p_description) > 2000
    or p_price_tzs is null or p_price_tzs not between 1 and 1000000000 or p_active is null then
    raise exception using errcode = '22023', message = 'Invalid product';
  end if;
  insert into public.soko_products(id, name, description, price_tzs, active)
    values(v_id, btrim(p_name), btrim(p_description), p_price_tzs, p_active)
    on conflict(id) do update set name = excluded.name, description = excluded.description,
      price_tzs = excluded.price_tzs, active = excluded.active, updated_at = now();
  return v_id;
end;
$fn$;

create or replace function public.soko_set_order_status(p_request_id uuid, p_expected_status text, p_status text)
returns text language plpgsql security definer set search_path = '' as $fn$
declare v_previous text;
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  select status into v_previous from public.soko_order_requests where request_id = p_request_id for update;
  if not found then raise exception using errcode = '22023', message = 'Order request not found'; end if;
  if p_expected_status is distinct from v_previous then
    raise exception using errcode = '40001', message = 'Order changed; refresh before updating';
  end if;
  if p_status is null or not ((v_previous = 'pending' and p_status in ('accepted','declined','cancelled'))
    or (v_previous = 'accepted' and p_status in ('fulfilled','cancelled'))) then
    raise exception using errcode = '22023', message = 'Invalid order status transition';
  end if;
  update public.soko_order_requests set status = p_status, updated_at = now() where request_id = p_request_id;
  insert into public.soko_order_status_events(request_id, actor_id, previous_status, next_status)
    values(p_request_id, auth.uid(), v_previous, p_status);
  return p_status;
end;
$fn$;

create or replace function public.soko_staff_snapshot() returns jsonb
language plpgsql stable security definer set search_path = '' as $fn$
begin
  if public.kikoa_is_staff() is not true then raise exception using errcode = '42501', message = 'Staff access required'; end if;
  return jsonb_build_object(
    'products', coalesce((select jsonb_agg(to_jsonb(p) order by p.name,p.id) from public.soko_products p), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(to_jsonb(o) - 'request_payload' order by o.created_at desc,o.request_id)
      from (select * from public.soko_order_requests order by created_at desc,request_id limit 100) o), '[]'::jsonb));
end;
$fn$;
revoke all on function public.soko_catalog(), public.soko_request_order(uuid,text,text,jsonb),
  public.soko_save_product(uuid,text,text,integer,boolean), public.soko_set_order_status(uuid,text,text),
  public.soko_staff_snapshot() from public, anon, authenticated;
grant execute on function public.soko_catalog(), public.soko_request_order(uuid,text,text,jsonb) to anon, authenticated;
grant execute on function public.soko_save_product(uuid,text,text,integer,boolean),
  public.soko_set_order_status(uuid,text,text), public.soko_staff_snapshot() to authenticated;
`;
