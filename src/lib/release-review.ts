import { backendReasons } from "./backend-permission.ts";

export const REVIEW_CASES = [
  { id:"write", label:"The main action returns a real backend success or receipt.", sw:"Hatua kuu inarudisha jibu au risiti kutoka backend halisi." },
  { id:"reload", label:"Saved data is still present after reloading.", sw:"Data iliyohifadhiwa bado ipo baada ya kufungua ukurasa upya." },
  { id:"permitted", label:"The intended users can access only the routes and data their roles allow.", sw:"Watumiaji wanaoruhusiwa wanaona njia na data zinazolingana na roles zao." },
  { id:"denied", label:"An unauthorized user is refused by the backend, not just by hidden buttons.", sw:"Backend inamkataa mtumiaji asiye na ruhusa, si kuficha button tu." },
  { id:"criteria", label:"The approved workflow criteria were tested on this preview.", sw:"Vigezo vya workflow vilivyoidhinishwa vimepimwa kwenye preview hii." },
] as const;
export const PREVIEW_RELEASE_PREFIX = "KIKOA_CHECKED_PREVIEW ";
export const RELEASE_REVIEW_PREFIX = "KIKOA_MANUAL_RELEASE_REVIEW ";
export const PRODUCTION_BINDING_PREFIX = "KIKOA_PRODUCTION_CHECKPOINT ";
export type CaseId = typeof REVIEW_CASES[number]["id"];

export function requiresReleaseReview(profile: string | null, spec?: Parameters<typeof backendReasons>[0] | null, paths: string[] = [], template = false) {
  return template || profile === "static-supabase" || backendReasons(spec).length > 0
    || paths.some(p => /^supabase\/(?:migrations|functions)\//.test(p));
}
export function hasCheckedPreview(logs: unknown) {
  return Array.isArray(logs) && logs.some(l => typeof l === "string" && l.startsWith(PREVIEW_RELEASE_PREFIX));
}
