import type { EntryTemplate } from "../../src/lib/entry-templates.ts";
import { starterSource } from "../../src/lib/starter-source.ts";
import { zuriBookingFiles } from "./zuri-booking.ts";

/** The same decision supplies the project, checkpoint and explanatory chat message. */
export function starterBlueprint(template: EntryTemplate, features: readonly string[]) {
  const booking = template.id === "zuri" && features.includes("database");
  const techProfile = booking ? "static-supabase" : "static-web";
  return {
    techProfile,
    settings: { starter: { id: template.id, version: 1, backend: booking ? "booking-requests" : "none" } },
    files: booking ? zuriBookingFiles() : { "index.html": starterSource(template.id) },
    requirements: {
      pages: [{ name: "Home", path: "index.html" }],
      ...(booking ? { data: { persistenceRequired: true }, booking: { mode: "request", confirmsAvailability: false, chargesGuests: false } } : {}),
    },
    architecture: { techProfile, database: { required: booking } },
    message: booking
      ? "Zuri Stays includes a real booking-request form and Supabase migration. In Databases, connect your existing development Supabase project and apply migrations. Booking stays disabled until that environment is ready. Publishing requires a separate, verified production database with every checkpoint migration applied, followed by your production approval. Review requests in the Supabase Table Editor: zuri_booking_requests. Only database administrators can read guest contacts. Requests do not confirm room availability or charge guests."
      : template.id === "zuri"
        ? "Zuri Stays is copied as a website preview. Saving real booking requests requires a plan with the database feature. This copy does not send bookings."
        : `${template.name} is copied into this project. Open Preview to see the same layout, then describe what you want to change.`,
  };
}
