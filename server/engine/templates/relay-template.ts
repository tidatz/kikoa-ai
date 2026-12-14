import { templateStaffSql, templateHtml, TEMPLATE_CORE } from "./shared.ts";
import { RELAY_SQL } from "./relay-sql.ts";
import { RELAY_CLIENT } from "./relay-client.ts";
import { RELAY_CRON_OPTIONAL_SQL, RELAY_CRON_PATH } from "./relay-automation.ts";

export const RELAY_MIGRATION = "supabase/migrations/0001_relay.sql";
const content = `<section><h2>Your workflows</h2><p>Run a workflow manually, or save a schedule and use “Run due workflows now”. This template creates database tasks and events. It does not send messages or call external services.</p>
<form id="relay-editor"><input name="id" type="hidden"><label>Workflow name<input name="name" minlength="2" maxlength="160" required></label>
<label>Status<select name="active"><option value="true">Active</option><option value="false">Paused</option></select></label>
<div id="relay-steps"></div><button id="relay-add-step" type="button">Add action</button><button type="submit">Save workflow</button>
<button id="relay-new" type="button">Clear editor</button></form><div id="relay-workflows" class="list"></div></section>
<section><h2>Schedules</h2><p>By default, use the button below to execute due work. Your database owner can separately enable automatic execution using the private Relay setup instructions. Saving a schedule does not enable background execution by itself. Overdue intervals are combined into one run per workflow.</p>
<form id="relay-schedule"><label>Workflow<select name="workflow" required></select></label>
<label>Every (minutes)<input name="minutes" type="number" min="1" max="10080" step="1" value="60" required></label>
<label>Next due (your local time)<input name="next" type="datetime-local" required></label>
<label>Schedule<select name="enabled"><option value="true">Enabled</option><option value="false">Disabled</option></select></label>
<button type="submit">Save schedule</button></form><button id="relay-run-due" type="button">Run due workflows now</button><div id="relay-schedules" class="list"></div></section>
<section><h2>Recent runs</h2><div id="relay-runs" class="list"></div></section>
<section><h2>Tasks</h2><div id="relay-tasks" class="list"></div></section>
<section><h2>Event log</h2><div id="relay-events" class="list"></div></section>
<style>#relay-steps{display:grid;gap:10px;width:100%}.relay-step{display:flex;flex-wrap:wrap;gap:8px}.relay-step label:last-of-type{flex:1;min-width:160px}
#relay-runs article,#relay-events article{overflow-wrap:anywhere}#relay-run-due{margin:12px 0}
@media(max-width:540px){#relay-editor>label,#relay-schedule>label{width:100%}.relay-step label{width:100%}.relay-step input{width:100%}}</style>`;
export function relayFiles(ownerEmail: string): Record<string, string> {
  return {
    "index.html": templateHtml({id:"relay",title:"Relay",subtitle:"Workflows, tasks and an execution history you can verify.",content}),
    "app.js": RELAY_CLIENT,
    "template-core.js": TEMPLATE_CORE,
    [RELAY_MIGRATION]: "begin;\n" + templateStaffSql(ownerEmail) + RELAY_SQL + "\ncommit;\n",
    [RELAY_CRON_PATH]: RELAY_CRON_OPTIONAL_SQL,
  };
}
