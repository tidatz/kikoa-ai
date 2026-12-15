import {deskClient,deskHtml,deskSql} from "./zuri-desk.ts";
import { starterSource } from "../../src/lib/starter-source.ts";
import { ZURI_BOOKING_SQL } from "./zuri-booking-sql.ts";
import { ZURI_BOOKING_CLIENT } from "./zuri-booking-client.ts";

export const ZURI_MIGRATION = "supabase/migrations/0001_zuri_booking_requests.sql";

const requestForm = `<section aria-labelledby="rooms-title"><h2 id="rooms-title">Choose your room</h2>
<p>Tell us when you would like to stay. The property will confirm availability and the final price.</p>
<div class="list"><article><span>Garden Room</span><strong>TSh 190,000 / night</strong></article>
<article><span>Ocean Suite</span><strong>TSh 285,000 / night</strong></article></div></section>
<section aria-labelledby="request-title"><h2 id="request-title">Request a booking</h2>
<p id="booking-note">This sends a request to the property. It is not a confirmed reservation, and you will not be charged.</p>
<form id="booking" aria-describedby="booking-note booking-status"><fieldset id="booking-fields" disabled>
<legend class="sr-only">Your stay and contact details</legend>
<label>Check-in<input name="arrival" type="date" required></label>
<label>Check-out<input name="departure" type="date" required></label>
<label>Guests<select name="guests"><option value="1">1 guest</option><option value="2">2 guests</option><option value="3">3 guests</option><option value="4">4 guests</option></select></label>
<label>Room<select name="room"><option value="garden">Garden Room</option><option value="ocean">Ocean Suite</option></select></label>
<label class="contact">Email<input name="contact" type="email" autocomplete="email" maxlength="254" required></label>
<button type="submit" disabled>Send booking request</button></fieldset></form>
<p id="booking-status" role="status" aria-live="polite">Online booking is not connected yet. No request can be sent.</p>
<button id="new-booking" type="button" hidden>Start another request</button>
<p class="privacy-note">Your contact details are shared with the property to respond to this request. Other visitors cannot view them.</p>
<noscript><p>Enable JavaScript to send a booking request.</p></noscript></section>`;

/** No credentials are embedded here. KIKOA supplies environment-scoped public config. */
export function zuriBookingFiles(ownerEmail?:string): Record<string, string> {
  const html = starterSource("zuri")
    .replace(/<section>[\s\S]*?<\/section>/, requestForm+(ownerEmail?deskHtml:""))
    .replace(/<script>[\s\S]*?<\/script>/g, "")
    .replace("</style>", `
#desk{margin-top:24px;overflow-wrap:anywhere}#desk summary{cursor:pointer;padding:14px 0;border-top:1px solid #14393233;font-weight:650}
fieldset{border:0;padding:0;margin:0;width:100%;display:flex;flex-wrap:wrap;align-items:end;gap:12px}
fieldset label{flex:1 1 140px;min-width:0}fieldset .contact{flex-basis:230px}
fieldset input,fieldset select{width:100%;min-height:44px}button{min-height:44px}
button:disabled{cursor:not-allowed;opacity:.6}#booking-status{min-height:1.5em;overflow-wrap:anywhere}
.privacy-note{font-size:13px;max-width:65ch}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(max-width:540px){fieldset label,fieldset .contact,fieldset button{flex-basis:100%;width:100%}.list article{align-items:start;flex-direction:column}}
</style>`)
    .replace("</body>", '<script type="module" src="./booking.js"></script></body>');
  if(ownerEmail)return {"index.html":html,"booking.js":ZURI_BOOKING_CLIENT+deskClient,[ZURI_MIGRATION]:ZURI_BOOKING_SQL.replace("notify pgrst",()=>deskSql(ownerEmail)+"\nnotify pgrst")};
  return { "index.html": html, "booking.js": ZURI_BOOKING_CLIENT, [ZURI_MIGRATION]: ZURI_BOOKING_SQL };
}
