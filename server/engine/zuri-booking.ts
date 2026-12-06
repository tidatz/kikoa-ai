import { starterSource } from "../../src/lib/starter-source.ts";

export const ZURI_MIGRATION = "supabase/migrations/0001_zuri_booking_requests.sql";

// Created in the customer's chosen Supabase environment, never the KIKOA platform database.
// Public clients can submit a request, but cannot read, list, update or delete stored contacts.
const migration = `create table if not exists public.zuri_booking_requests (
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
revoke all on public.zuri_booking_requests from public, anon, authenticated;
create policy zuri_database_owner_access on public.zuri_booking_requests
  to postgres using (true) with check (true);
create function public.zuri_request_booking(p_request_id uuid, p_arrival date, p_departure date,
  p_guests integer, p_room text, p_contact text) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  normalized_contact text := lower(trim(p_contact));
  booking public.zuri_booking_requests%rowtype;
begin
  if p_request_id is null or p_arrival is null or p_departure is null or p_guests is null or p_room is null
     or p_arrival < (now() at time zone 'Africa/Dar_es_Salaam')::date
     or p_arrival > (now() at time zone 'Africa/Dar_es_Salaam')::date + 365
     or p_departure <= p_arrival or p_departure > p_arrival + 30
     or p_guests not between 1 and 4 or p_room not in ('garden','ocean')
     or normalized_contact is null or char_length(normalized_contact) > 254
     or normalized_contact !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception using errcode = '22023', message = 'Invalid booking request';
  end if;
  insert into public.zuri_booking_requests(request_id, arrival, departure, guests, room, contact)
    values(p_request_id, p_arrival, p_departure, p_guests, p_room, normalized_contact)
    on conflict(request_id) do nothing;
  select * into booking from public.zuri_booking_requests where request_id = p_request_id;
  if booking.arrival <> p_arrival or booking.departure <> p_departure or booking.guests <> p_guests
     or booking.room <> p_room or booking.contact <> normalized_contact then
    raise exception using errcode = '22023', message = 'Invalid booking request';
  end if;
  return p_request_id;
end;
$body$;
revoke all on function public.zuri_request_booking(uuid,date,date,integer,text,text) from public;
grant usage on schema public to anon, authenticated;
grant execute on function public.zuri_request_booking(uuid,date,date,integer,text,text) to anon, authenticated;
`;

const requestForm = `<section aria-labelledby="request-title"><h2 id="request-title">Request a booking</h2>
<p>Send your dates and contact email to the property. This is not a confirmed reservation, and you will not be charged.</p>
<form id="booking"><label>Check-in<input name="arrival" type="date" required></label>
<label>Check-out<input name="departure" type="date" required></label>
<label>Guests<select name="guests"><option value="1">1 guest</option><option value="2">2 guests</option><option value="3">3 guests</option><option value="4">4 guests</option></select></label>
<label>Room<select name="room"><option value="garden">Garden Room</option><option value="ocean">Ocean Suite</option></select></label>
<label>Email<input name="contact" type="email" autocomplete="email" maxlength="254" required></label>
<button type="submit" disabled>Send booking request</button></form>
<p id="booking-status" role="status">Checking booking service…</p></section>`;

const script = `import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./kikoa.config.js";
const form = document.querySelector("#booking");
const button = form.querySelector("button");
const status = document.querySelector("#booking-status");
let prior = "", requestId = "", sending = false;
if (SUPABASE_URL && SUPABASE_ANON_KEY) {
  status.textContent = "";
  button.disabled = false;
} else status.textContent = "Online booking is not connected yet. No booking can be sent.";
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sending || !SUPABASE_URL || !SUPABASE_ANON_KEY) return;
  const values = new FormData(form);
  const valuesKey = JSON.stringify(Array.from(values.entries()));
  const arrival = String(values.get("arrival")), departure = String(values.get("departure"));
  if (!arrival || !departure || departure <= arrival) {
    status.textContent = "Check-out must be after check-in.";
    return;
  }
  if (prior !== valuesKey) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const h = Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
    requestId = [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join("-");
    prior = valuesKey;
  }
  sending = true;
  button.disabled = true;
  status.textContent = "Sending booking request…";
  try {
    const res = await fetch(new URL("/rest/v1/rpc/zuri_request_booking", SUPABASE_URL), {
      method: "POST", headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ p_request_id: requestId, p_arrival: arrival, p_departure: departure,
        p_guests: Number(values.get("guests")), p_room: values.get("room"), p_contact: values.get("contact") })
    });
    if (!res.ok || await res.json() !== requestId) throw Error("Booking not confirmed by the server");
    status.textContent = "Request received. Save reference " + requestId + ". Your reservation is not yet confirmed.";
    form.reset();
    prior = "";
  } catch {
    status.textContent = "Could not confirm that your request was received. Check your dates or retry with the same details.";
  } finally {
    sending = false;
    button.disabled = false;
  }
});`;

export function zuriBookingFiles(): Record<string, string> {
  return {
    "index.html": starterSource("zuri").replace("</main>", requestForm + "</main>").replace("</body>", '<script type="module" src="./booking.js"></script></body>'),
    "booking.js": script,
    [ZURI_MIGRATION]: migration,
  };
}
