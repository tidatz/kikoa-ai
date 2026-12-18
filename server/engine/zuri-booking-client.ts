export const ZURI_NIGHTLY_TSH = { garden: 190_000, ocean: 285_000 } as const;

/** The generated module is also imported directly by the client regression suite. */
export const ZURI_BOOKING_CLIENT = String.raw`import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./kikoa.config.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST = /^[0-9a-f]{64}$/;
const DAY = 86400000;
const ROOM_RATES = ${JSON.stringify(ZURI_NIGHTLY_TSH)};

export function normalizedBooking(values) {
  return {
    p_arrival: String(values.get("arrival") || ""),
    p_departure: String(values.get("departure") || ""),
    p_guests: Number(values.get("guests")),
    p_room: String(values.get("room") || ""),
    p_contact: String(values.get("contact") || "").trim().toLowerCase()
  };
}

export function tanzaniaToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Africa/Dar_es_Salaam", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = type => parts.find(p => p.type === type).value;
  return part("year") + "-" + part("month") + "-" + part("day");
}

function dateNumber(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? +date : NaN;
}

export function stayEstimate({ p_arrival, p_departure, p_room }, today) {
  const arrival = dateNumber(p_arrival), departure = dateNumber(p_departure);
  const start = dateNumber(today), nights = (departure - arrival) / DAY;
  if (!Number.isInteger(nights) || nights < 1 || nights > 30 || !Number.isFinite(start) || arrival < start || arrival > start + 365 * DAY || !Object.hasOwn(ROOM_RATES, p_room)) return null;
  return { nights, total: nights * ROOM_RATES[p_room] };
}

function paintEstimate(form, output) {
  if (!output) return;
  const selected = ["arrival", "departure", "room"].map(field => form.elements.namedItem(field)?.value || "");
  const value = stayEstimate({ p_arrival: selected[0], p_departure: selected[1], p_room: selected[2] }, tanzaniaToday());
  const text = value ? "Estimated room total: TSh " + value.total.toLocaleString("en-TZ") + " for " +
    value.nights + (value.nights === 1 ? " night." : " nights.") : "";
  if (output.textContent !== text) output.textContent = text;
}

export function bookingError(booking, today, replay = false) {
  const arrival = dateNumber(booking.p_arrival), departure = dateNumber(booking.p_departure);
  if (!Number.isFinite(arrival) || !Number.isFinite(departure)) return "Choose valid check-in and check-out dates.";
  if (departure <= arrival || departure - arrival > 30 * DAY) return "Choose a stay of 1 to 30 nights.";
  const start = dateNumber(today);
  if (!replay && (arrival < start || arrival > start + 365 * DAY)) return "Check-in must be today or within the next 365 days (Tanzania time).";
  if (!Number.isInteger(booking.p_guests) || booking.p_guests < 1 || booking.p_guests > 4) return "Choose 1 to 4 guests.";
  if (!["garden", "ocean"].includes(booking.p_room)) return "Choose a room from the list.";
  if (booking.p_contact.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(booking.p_contact)) return "Enter a valid contact email.";
  return null;
}

export function readPending(fragment) {
  const params = new URLSearchParams(String(fragment).replace(/^#/, ""));
  const id = params.get("zuri_request"), fingerprint = params.get("zuri_fingerprint");
  return UUID.test(id || "") && DIGEST.test(fingerprint || "") ? { id, fingerprint } : null;
}

function newId(crypto) {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

async function fingerprint(crypto, id, booking, scope) {
  // Salt the hash with an unpredictable UUID and scope it to this database.
  // Neither contact details nor dates are written to browser storage or the URL.
  const bytes = new TextEncoder().encode(JSON.stringify([scope, id, booking]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

export async function bookingIdentity(crypto, pending, booking, scope) {
  if (pending && await fingerprint(crypto, pending.id, booking, scope) === pending.fingerprint) {
    return { ...pending, replay: true };
  }
  const id = newId(crypto);
  return { id, fingerprint: await fingerprint(crypto, id, booking, scope), replay: false };
}

export function mountBookingForm(doc, config, environment = globalThis) {
  const form = doc.querySelector("#booking");
  if (!form) return;
  const fields = doc.querySelector("#booking-fields"), button = form.querySelector('button[type="submit"]');
  const status = doc.querySelector("#booking-status"), another = doc.querySelector("#new-booking");
  const estimate = doc.querySelector("#stay-estimate");
  const refreshEstimate = () => paintEstimate(form, estimate);
  form.addEventListener("input", refreshEstimate);
  form.addEventListener("change", refreshEstimate);
  refreshEstimate();
  let sending = false, completed = false;
  const connected = !!config.url && !!config.key;
  const supported = !!environment.crypto?.subtle && typeof environment.crypto.getRandomValues === "function";
  const pending = readPending(environment.location.hash);
  if (connected && supported) {
    fields.disabled = false;
    button.disabled = false;
    status.textContent = pending
      ? "An earlier request may have been sent. Enter the same details to retry safely. Reference " + pending.id + "."
      : "Choose your stay and send a request. The property will confirm availability.";
  } else if (connected) {
    status.textContent = "Open this page in a modern browser over HTTPS to send a booking request.";
  }

  another.addEventListener("click", () => {
    if (sending || !completed) return;
    // Explicit new intent: a successful request cannot accidentally be sent twice.
    environment.location.replace("#");
    if (readPending(environment.location.hash)) {
      status.textContent = "Could not start a new request. Reload the page and try again.";
      return;
    }
    completed = false;
    form.reset();
    refreshEstimate();
    fields.disabled = false;
    button.disabled = false;
    another.hidden = true;
    status.textContent = "Choose the details for your new request.";
    form.elements.namedItem("arrival").focus();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (sending || completed || !connected || !supported) return;
    // Lock synchronously, including the asynchronous fingerprint step.
    sending = true;
    const booking = normalizedBooking(new environment.FormData(form));
    fields.disabled = true;
    button.disabled = true;
    form.setAttribute("aria-busy", "true");
    status.textContent = "Checking your request…";
    try {
      const identity = await bookingIdentity(environment.crypto, readPending(environment.location.hash), booking, config.url);
      const invalid = bookingError(booking, tanzaniaToday(), identity.replay);
      if (invalid) { status.textContent = invalid; return; }
      // CSP sandboxed KIKOA pages have only in-memory storage. The fragment survives
      // reload and is not sent to the HTTP server. Persist BEFORE any network write.
      environment.location.replace("#zuri_request=" + identity.id + "&zuri_fingerprint=" + identity.fingerprint);
      if (readPending(environment.location.hash)?.id !== identity.id) throw Error("Could not preserve the retry reference");
      status.textContent = "Sending booking request…";
      const response = await environment.fetch(new URL("/rest/v1/rpc/zuri_request_booking", config.url), {
        method: "POST", credentials: "omit",
        headers: { apikey: config.key, "Content-Type": "application/json" },
        signal: environment.AbortSignal.timeout(12000),
        body: JSON.stringify({ p_request_id: identity.id, ...booking })
      });
      if (!response.ok || await response.json() !== identity.id) throw Error("Request receipt is not verified");
      completed = true;
      status.textContent = "Request received. Save reference " + identity.id + ". Your reservation is not yet confirmed. The property will contact you.";
      another.hidden = false;
    } catch {
      status.textContent = "Could not confirm that your request was received. Keep this page and retry with the same details to avoid a duplicate request. If the problem continues, contact the property.";
    } finally {
      sending = false;
      fields.disabled = completed;
      button.disabled = completed;
      form.removeAttribute("aria-busy");
    }
  });
}

if (typeof document !== "undefined") {
  document.querySelector("#explore")?.addEventListener("click",()=>{const target=document.querySelector("#browse");target.focus({preventScroll:true});target.scrollIntoView({block:"start"});});
  mountBookingForm(document, { url: SUPABASE_URL, key: SUPABASE_ANON_KEY });
}
`;
