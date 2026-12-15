import type { EntryTemplate } from "../../src/lib/entry-templates.ts";

export type FullStackTemplateId = EntryTemplate["id"] | "records";
export type TemplateBackend = "private-records" | "social" | "booking-requests" | "commerce" | "crm" | "inventory" | "workflow" | "payments";
export type TemplateContract = {
  id: FullStackTemplateId;
  name: string;
  backend: TemplateBackend;
  migrationPath: string;
  requiredFiles: readonly string[];
  optionalFiles?: readonly string[];
  rpcMarker: RegExp;
  runtime?: {
    slug: "payline";
    contractVersion: 1;
    configPath: "supabase/config.toml";
    entrypoint: "supabase/functions/payline/index.ts";
    requiredSources: readonly string[];
    verifyJwt: false;
  };
};

const standard = (id: Exclude<FullStackTemplateId, "zuri">, name: string, backend: TemplateBackend): TemplateContract => ({
  id, name, backend, migrationPath: `supabase/migrations/0001_${id}.sql`,
  requiredFiles: ["index.html", "app.js", "template-core.js", `supabase/migrations/0001_${id}.sql`],
  rpcMarker: new RegExp(`\\b${id}_[a-z_]+\\b`),
});

/** Server-owned contracts. An AI edit cannot turn a copied business app into a frontend-only publish. */
export const TEMPLATE_CONTRACTS: Readonly<Record<FullStackTemplateId, TemplateContract>> = Object.freeze({
  records:{id:"records",name:"Record tracker",backend:"private-records",migrationPath:"supabase/migrations/0001_records.sql",
    requiredFiles:["index.html","records.js","supabase/migrations/0001_records.sql"],rpcMarker:/\bkikoa_private_records\b/},
  baraza: {
    id:"baraza", name:"Baraza", backend:"social", migrationPath:"supabase/migrations/0001_baraza.sql",
    requiredFiles:["index.html","baraza.js","supabase/migrations/0001_baraza.sql","supabase/migrations/0002_realtime.sql"],
    rpcMarker:/\bbaraza_entries\b/,
  },
  zuri: {
    id: "zuri", name: "Zuri Stays", backend: "booking-requests",
    migrationPath: "supabase/migrations/0001_zuri_booking_requests.sql",
    requiredFiles: ["index.html", "booking.js", "supabase/migrations/0001_zuri_booking_requests.sql"],
    rpcMarker: /\bzuri_request_booking\b/,
  },
  soko: standard("soko", "Soko Studio", "commerce"),
  flowdesk: standard("flowdesk", "Flowdesk", "crm"),
  stockroom: standard("stockroom", "Stockroom", "inventory"),
  relay: { ...standard("relay", "Relay", "workflow"), optionalFiles: ["supabase/optional/relay_cron.sql"] },
  payline: {
    ...standard("payline", "Payline", "payments"),
    requiredFiles: [...standard("payline", "Payline", "payments").requiredFiles,
      "supabase/functions/payline/index.ts", "supabase/functions/payline/handler.ts", "supabase/config.toml"],
    runtime: {
      slug: "payline", contractVersion: 1, configPath: "supabase/config.toml", entrypoint: "supabase/functions/payline/index.ts",
      requiredSources: ["supabase/functions/payline/index.ts", "supabase/functions/payline/handler.ts"], verifyJwt: false,
    },
  },
});

export function templateContract(id: unknown): TemplateContract | null {
  return typeof id === "string" && Object.hasOwn(TEMPLATE_CONTRACTS, id) ? TEMPLATE_CONTRACTS[id as FullStackTemplateId] : null;
}

export type TemplateProject = { id: string; settings?: unknown };
export type TemplateSpec = { brief?: unknown; architecture?: unknown };

export function projectTemplateContracts(project: TemplateProject, files: Record<string, string>, specs: readonly TemplateSpec[] = []) {
  const starter = (project.settings as { starter?: { id?: unknown; backend?: unknown } } | null)?.starter;
  const assigned = templateContract(starter?.id);
  const fromSpecs = specs.flatMap(spec => {
    const contract = templateContract((spec.brief as { entryTemplate?: unknown } | null)?.entryTemplate);
    return contract && (spec.architecture as { database?: { required?: boolean } } | null)?.database?.required === true ? [contract] : [];
  });
  const unique = (contracts: TemplateContract[]) => [...new Map(contracts.map(contract => [contract.id, contract])).values()];
  const contracts = Object.values(TEMPLATE_CONTRACTS);
  // Provenance cannot hide an additional backend added by a later edit. Mixed
  // contracts must reach the publishing guard, especially when one needs Edge verification.
  const detected = contracts.filter(contract => Object.hasOwn(files, contract.migrationPath)
    || contract.runtime?.requiredSources.some(path => Object.hasOwn(files, path))
    || Object.values(files).some(content => contract.rpcMarker.test(content)));
  return unique([...(assigned && starter?.backend === assigned.backend ? [assigned] : []), ...fromSpecs, ...detected]);
}
