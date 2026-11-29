/**
 * Compatibility registry: what KIKOA can actually build, preview, test and deploy today.
 * The Solution Architect may only choose profiles whose requirements are met for the user.
 */
export interface TechProfile {
  id: string; name: string; summary: string;
  status: "available" | "requires_integration" | "planned";
  requires: string[]; // integration providers that must be connected
  preview: "browser_sandbox" | "remote_sandbox" | "none";
  deployTargets: string[];
  checks: string[];
}

export const TECH_PROFILES: TechProfile[] = [
  {
    id: "static-web", name: "Web (HTML, CSS, JavaScript modules)",
    summary: "Multi-page websites, landing pages and client-side web apps. Installable as a PWA when a manifest and service worker are generated.",
    status: "available", requires: [], preview: "browser_sandbox", deployTargets: ["kikoa", "netlify", "vercel"],
    checks: ["structure", "references", "js_syntax", "css_syntax", "responsive", "security", "requirements"],
  },
  {
    id: "static-supabase", name: "Full-stack web app + Supabase PostgreSQL",
    summary: "Web frontend with a managed PostgreSQL backend: Supabase Auth, auto-generated REST API, SQL functions (RPC), Row Level Security policies and SQL migrations.",
    status: "available", requires: [], preview: "browser_sandbox", deployTargets: ["kikoa", "netlify", "vercel"],
    checks: ["structure", "references", "js_syntax", "css_syntax", "responsive", "security", "requirements", "sql_rls"],
  },
  {
    id: "vite-react", name: "React + Vite + TypeScript",
    summary: "Component-based SPA with npm dependencies. Installed, type-checked, tested and built inside an isolated remote sandbox.",
    status: "requires_integration", requires: ["vercel_sandbox"], preview: "remote_sandbox", deployTargets: ["netlify", "vercel"],
    checks: ["install", "typecheck", "lint", "test", "build", "security"],
  },
  {
    id: "expo-mobile", name: "Expo / React Native (Android & iOS)",
    summary: "Planned. KIKOA does not yet produce Android or iOS builds; a responsive web app or PWA is generated instead when requested.",
    status: "planned", requires: ["vercel_sandbox", "expo"], preview: "none", deployTargets: [], checks: [],
  },
];

export const DEPLOY_PROVIDERS = [
  { id: "kikoa", name: "KIKOA Hosting", requires: [], note: "Built in. Static hosting on the KIKOA domain and verified custom domains." },
  { id: "netlify", name: "Netlify", requires: ["netlify"], note: "Deploys to a site in your Netlify account via the Netlify API." },
  { id: "vercel", name: "Vercel", requires: ["vercel"], note: "Deploys to your Vercel account via the Vercel API." },
  { id: "cloudflare", name: "Cloudflare Pages", requires: ["cloudflare_pages"], note: "Not available yet." , planned: true },
];

export const profileById = (id?: string | null) => TECH_PROFILES.find((p) => p.id === id) ?? TECH_PROFILES[0];

export function availableProfiles(connected: string[]) {
  return TECH_PROFILES.map((p) => ({
    ...p,
    usable: p.status !== "planned" && p.requires.every((r) => connected.includes(r)),
  }));
}

/** Reserved file written by KIKOA (never by the AI) with the browser-safe database config. */
export const RESERVED_CONFIG = "kikoa.config.js";
/** Path older prompts told the AI to import. Served and validated as an alias of RESERVED_CONFIG. */
export const LEGACY_CONFIG = "kikoa.config.ts";
