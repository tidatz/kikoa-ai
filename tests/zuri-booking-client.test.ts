import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { ZURI_BOOKING_CLIENT } from "../server/engine/zuri-booking-client.ts";

// Import the exact shipped module, substituting only KIKOA's injected configuration.
const moduleSource = ZURI_BOOKING_CLIENT.replace(
  'import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./kikoa.config.js";',
  "const SUPABASE_URL = null, SUPABASE_ANON_KEY = null;",
);
const client = await import("data:text/javascript;base64," + Buffer.from(moduleSource).toString("base64"));
const valid = { p_arrival: "2026-12-08", p_departure: "2026-12-10", p_guests: 2, p_room: "garden", p_contact: "guest@example.com" };
const fragment = (identity: { id: string; fingerprint: string }) => `#zuri_request=${identity.id}&zuri_fingerprint=${identity.fingerprint}`;

test("client normalizes the same payload that the RPC stores", () => {
  const values = new FormData();
  for (const [key, value] of Object.entries({ arrival: valid.p_arrival, departure: valid.p_departure, guests: "2", room: "garden", contact: " GUEST@EXAMPLE.COM " })) values.set(key, value);
  assert.deepEqual(client.normalizedBooking(values), valid);
});

test("property date follows Tanzania at midnight independently of the visitor timezone", () => {
  assert.equal(client.tanzaniaToday(new Date("2026-12-07T20:59:59Z")), "2026-12-07");
  assert.equal(client.tanzaniaToday(new Date("2026-12-07T21:00:00Z")), "2026-12-08");
});

test("client validates actual calendar dates, date limits, guests, rooms and email", () => {
  assert.equal(client.bookingError(valid, "2026-12-08"), null);
  for (const change of [
    { p_arrival: "2026-02-31" }, { p_arrival: "invalid" }, { p_departure: valid.p_arrival },
    { p_departure: "2027-01-08" }, { p_arrival: "2026-12-07" },
    { p_arrival: "2027-12-09", p_departure: "2027-12-10" }, { p_guests: 0 },
    { p_guests: 1.5 }, { p_guests: 5 }, { p_room: "unknown" }, { p_contact: "guest@example" },
    { p_contact: "guest name@example.com" }, { p_contact: "a".repeat(255) + "@example.com" },
  ]) assert.ok(client.bookingError({ ...valid, ...change }, "2026-12-08"), JSON.stringify(change));
  assert.equal(client.bookingError({ ...valid, p_arrival: "2027-12-08", p_departure: "2028-01-07", p_guests: 4 }, "2026-12-08"), null);
});

test("old identical pending requests reach the server for replay without accepting new past bookings", () => {
  assert.ok(client.bookingError(valid, "2026-12-09", false));
  assert.equal(client.bookingError(valid, "2026-12-09", true), null);
  assert.ok(client.bookingError({ ...valid, p_guests: 9 }, "2026-12-09", true));
});

test("retry identity survives reconstruction from the fragment without storing guest data", async () => {
  const first = await client.bookingIdentity(webcrypto, null, valid, "https://test.supabase.co");
  assert.equal(first.replay, false);
  const serialized = fragment(first);
  assert.doesNotMatch(serialized, /guest|example|2026-12-08|2026-12-10|garden|%40|@/);
  assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(first.fingerprint, /^[a-f0-9]{64}$/);
  const retry = await client.bookingIdentity(webcrypto, client.readPending(serialized), { ...valid }, "https://test.supabase.co");
  assert.equal(retry.id, first.id);
  assert.equal(retry.replay, true);
});

test("changed details or database scope receive a fresh idempotency key", async () => {
  const first = await client.bookingIdentity(webcrypto, null, valid, "development");
  const pending = client.readPending(fragment(first));
  for (const change of [{ p_contact: "other@example.com" }, { p_guests: 3 }, { p_room: "ocean" }, { p_departure: "2026-12-11" }]) {
    const next = await client.bookingIdentity(webcrypto, pending, { ...valid, ...change }, "development");
    assert.notEqual(next.id, first.id);
    assert.equal(next.replay, false);
  }
  assert.notEqual((await client.bookingIdentity(webcrypto, pending, valid, "production")).id, first.id);
});

test("malformed or unrelated fragments cannot supply a request identity", () => {
  for (const hash of ["", "#booking", "#zuri_request=anything", "#zuri_request=00000000-0000-4000-8000-000000000000&zuri_fingerprint=bad"])
    assert.equal(client.readPending(hash), null);
});

test("room estimate is deterministic, price-labeled currency is not part of the request", () => {
  const twoNights = { ...valid, p_arrival: "2027-01-12", p_departure: "2027-01-14" };
  assert.deepEqual(client.stayEstimate(twoNights, "2027-01-12"), { nights: 2, total: 380_000 });
  assert.deepEqual(client.stayEstimate({ ...twoNights, p_room:"ocean" }, "2027-01-12"), { nights: 2, total: 570_000 });
  for(const change of [{p_room:"constructor"},{p_departure:"2027-01-12"},{p_arrival:"2027-02-30"},{p_departure:"2027-03-07"},{p_arrival:"2027-01-11"}]) {
    assert.equal(client.stayEstimate({...twoNights,...change},"2027-01-12"),null);
  }
  assert.deepEqual(Object.keys(client.normalizedBooking(new FormData())),
    ["p_arrival","p_departure","p_guests","p_room","p_contact"]);
});

test("mounted estimate changes rooms and clears invalid dates without sending anything", () => {
  const date = new Date().toISOString().slice(0,10);
  const tomorrow = (n: number) => new Date(Date.parse(date) + n*86_400_000).toISOString().slice(0,10);
  const values: Record<string,{value:string}> = { arrival:{value:tomorrow(3)}, departure:{value:tomorrow(5)}, room:{value:"garden"} };
  const events: Record<string,Function> = {};
  const button = {}, output = {textContent:""}, status = {}, fields = {};
  const form = { querySelector:()=>button, elements:{namedItem:(key:string)=>values[key]}, addEventListener:(k:string,v:Function)=>events[k]=v };
  const nodes: Record<string,unknown> = {"#booking":form,"#booking-fields":fields,"#booking-status":status,"#new-booking":{addEventListener(){}}, "#stay-estimate":output};
  client.mountBookingForm({querySelector:(k:string)=>nodes[k]}, {url:"https://db.invalid",key:"fixture"}, {crypto:webcrypto,location:{hash:""},fetch:()=>assert.fail("No estimate network call")});
  assert.match(output.textContent,/TSh 380,000 for 2 nights/);
  values.room.value="ocean"; events.change();
  assert.match(output.textContent,/TSh 570,000 for 2 nights/);
  values.departure.value=values.arrival.value; events.input();
  assert.equal(output.textContent,"");
});
