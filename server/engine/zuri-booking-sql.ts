/** Customer-database migration. Replaying it must preserve requests and restore the narrow public ACL. */
export const ZURI_BOOKING_SQL = `begin;
-- Serialize recovery retries as well as concurrent first-time migration attempts.
select pg_catalog.pg_advisory_xact_lock(1988073109, 1);

create table if not exists public.zuri_booking_requests (
  request_id uuid primary key,
  arrival date not null,
  departure date not null,
  guests smallint not null check (guests between 1 and 4),
  room text not null check (room in ('garden', 'ocean')),
  contact text not null check (char_length(contact) between 3 and 254),
  created_at timestamptz not null default now(),
  check (departure > arrival and departure <= arrival + 30)
);
alter table public.zuri_booking_requests enable row level security;
-- Supabase defaults can grant table access automatically. Public clients only execute the RPC.
revoke all on public.zuri_booking_requests from public, anon, authenticated;
-- A table-level REVOKE does not remove earlier column-level grants.
revoke all (request_id, arrival, departure, guests, room, contact, created_at)
  on public.zuri_booking_requests from public, anon, authenticated;
do $policy$
begin
  if not exists (select 1 from pg_catalog.pg_policies
    where schemaname = 'public' and tablename = 'zuri_booking_requests'
      and policyname = 'zuri_database_owner_access') then
    create policy zuri_database_owner_access on public.zuri_booking_requests
      to postgres using (true) with check (true);
  end if;
end;
$policy$;
alter policy zuri_database_owner_access on public.zuri_booking_requests
  to postgres using (true) with check (true);

create or replace function public.zuri_request_booking(p_request_id uuid, p_arrival date, p_departure date,
  p_guests integer, p_room text, p_contact text) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  normalized_contact text := lower(trim(p_contact));
  property_today date := (now() at time zone 'Africa/Dar_es_Salaam')::date;
  booking public.zuri_booking_requests%rowtype;
begin
  if p_request_id is null or p_arrival is null or p_departure is null or p_guests is null or p_room is null
     or p_departure <= p_arrival or p_departure > p_arrival + 30
     or p_guests not between 1 and 4 or p_room not in ('garden','ocean')
     or normalized_contact is null or char_length(normalized_contact) > 254
     or normalized_contact !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception using errcode = '22023', message = 'Invalid booking request';
  end if;

  -- A request committed before midnight must still be acknowledged on a later retry.
  select * into booking from public.zuri_booking_requests where request_id = p_request_id;
  if found then
    if booking.arrival is distinct from p_arrival or booking.departure is distinct from p_departure
       or booking.guests is distinct from p_guests or booking.room is distinct from p_room
       or booking.contact is distinct from normalized_contact then
      raise exception using errcode = '22023', message = 'Invalid booking request';
    end if;
    return p_request_id;
  end if;

  if p_arrival < property_today or p_arrival > property_today + 365 then
    raise exception using errcode = '22023', message = 'Invalid booking request';
  end if;
  insert into public.zuri_booking_requests(request_id, arrival, departure, guests, room, contact)
    values(p_request_id, p_arrival, p_departure, p_guests, p_room, normalized_contact)
    on conflict(request_id) do nothing;

  -- The separate statement sees an identical concurrent insert after its unique-key lock commits.
  select * into booking from public.zuri_booking_requests where request_id = p_request_id;
  if not found then
    raise exception using errcode = '40001', message = 'Please retry the same booking request';
  end if;
  if booking.arrival is distinct from p_arrival or booking.departure is distinct from p_departure
     or booking.guests is distinct from p_guests or booking.room is distinct from p_room
     or booking.contact is distinct from normalized_contact then
    raise exception using errcode = '22023', message = 'Invalid booking request';
  end if;
  return p_request_id;
end;
$body$;
revoke all on function public.zuri_request_booking(uuid,date,date,integer,text,text) from public, anon, authenticated;
grant usage on schema public to anon, authenticated;
grant execute on function public.zuri_request_booking(uuid,date,date,integer,text,text) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
`;
