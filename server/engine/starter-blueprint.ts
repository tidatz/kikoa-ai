import { barazaFiles } from "./baraza.ts";
import type { EntryTemplate } from "../../src/lib/entry-templates.ts";
import { starterSource } from "../../src/lib/starter-source.ts";
import { zuriBookingFiles } from "./zuri-booking.ts";
import { templateContract } from "./template-contracts.ts";
import { sokoFiles } from "./templates/soko-template.ts";
import { flowdeskFiles } from "./templates/flowdesk-template.ts";
import { stockroomFiles } from "./templates/stockroom-template.ts";
import { relayFiles } from "./templates/relay-template.ts";
import { paylineFiles } from "./templates/payline-template.ts";

const staffFactories = { soko: sokoFiles, flowdesk: flowdeskFiles, stockroom: stockroomFiles, relay: relayFiles, payline: paylineFiles };
const capabilities = {
  soko: "Public product catalogue, cart and durable order requests with server-calculated prices. Staff manage products and order status. Order requests do not charge customers.",
  flowdesk: "Private contacts, companies, sales stages and follow-up dates. Authorized staff create, update and archive records; conflicting edits are rejected.",
  stockroom: "Private SKU catalogue, low-stock alerts and inventory value. Stock changes use atomic, idempotent, append-only movements and cannot make balances negative.",
  relay: "Saved workflows, tasks, event logs and persisted run results. Supported actions are create-task and append-event. Manual runs and Run due workflows now execute in the database. Background execution is off by default: after completing owner setup, your database administrator can separately review and run supabase/optional/relay_cron.sql in an existing database with pg_cron enabled. That optional script is never applied by template migrations. No external messaging provider is connected.",
  payline: "Private invoices, payment links, transaction attempts and verified receipts. Mobile money uses your own Snippe account through a Supabase Edge Function. A frontend click or redirect cannot mark an invoice paid.",
};

/** The same decision supplies the project, checkpoint and explanatory chat message. */
export function starterBlueprint(template: EntryTemplate, features: readonly string[], ownerEmail?: string) {
  const booking = template.id === "zuri" && features.includes("database");
  const backend = features.includes("database");
  const contract = templateContract(template.id)!;
  const techProfile = backend ? "static-supabase" : "static-web";
  if (template.id==="baraza" && backend) return {
    techProfile, settings:{starter:{id:template.id,version:1,backend:contract.backend}},
    files:barazaFiles(),
    requirements:{pages:[{name:"Home",path:"index.html"}],auth:{required:true},data:{persistenceRequired:true}},
    architecture:{techProfile,database:{required:true}},
    message:"Baraza copied. Connect your development Supabase project in Databases and apply both migrations before signing in. Share user IDs privately for direct messages. Messages refresh periodically when Realtime is unavailable.",
  };
  const files = !backend ? { "index.html": starterSource(template.id) } : booking ? zuriBookingFiles(ownerEmail)
    : staffFactories[template.id as keyof typeof staffFactories](ownerEmail ?? "");
  return {
    techProfile,
    settings: { starter: { id: template.id, version: 1, backend: backend ? contract.backend : "none" } },
    files,
    requirements: {
      pages: [{ name: "Home", path: "index.html" }],
      ...(backend ? { data: { persistenceRequired: true }, ...(booking ? { booking: { mode: "request", confirmsAvailability: false, chargesGuests: false } }
        : { authentication: { requiredForStaff: true, roles: ["owner", "member"], bootstrap: "one-time-private-code" }, backend: { kind: contract.backend, serverRuntimeRequired: !!contract.runtime } }) } : {}),
    },
    architecture: { techProfile, database: { required: backend }, ...(contract.runtime && backend ? { serverRuntime: { provider: "supabase-edge", function: "payline" } } : {}) },
    message: booking
      ? "Zuri Stays includes a real booking-request form and Supabase migration. In Databases, connect your existing development Supabase project and apply migrations. Booking stays disabled until that environment is ready. Publishing requires a separate, verified production database with every checkpoint migration applied, followed by your production approval. Open Property staff to manage requests. Use your confirmed Supabase owner account and the one-time private setup code in the migration. Keep this migration private. Each listed room has capacity for one reservation at a time. Requests do not confirm room availability or charge guests."
      : backend
        ? `${template.name} is copied with its frontend and real Supabase backend. ${capabilities[template.id as keyof typeof capabilities]} In Databases, connect an existing development Supabase project and apply the migration. Create or sign in to a confirmed Supabase Auth account using your KIKOA owner email, then enter the one-time owner setup code from the PRIVATE OWNER SETUP CODE comment in ${contract.migrationPath}. Keep that migration private. To grant another confirmed user access, a database administrator can add their Supabase Auth user ID to kikoa_staff with role member. Publishing requires a separate verified production database and the exact migrations, then production approval.${contract.runtime ? " Set SNIPPE_API_KEY and SNIPPE_WEBHOOK_SECRET in that Supabase project's Edge Function secrets, then explicitly deploy and verify the Payline backend from Databases. Payment operations stay disabled until those checks pass." : ""}`
        : `${template.name} is copied as a visual preview. Saving real business data requires a plan with the database feature. This preview does not create bookings, orders, inventory movements, workflow runs or payments.`,
  };
}
