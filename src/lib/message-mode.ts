import { systemIntent, systemOutcomeDirective } from "./system-intent.ts";

export const modes = ["auto", "ask", "plan", "edit"] as const;
export type Mode = typeof modes[number];

// Publishing is separate from editing files. Declining it must not cancel a requested edit.
const publicationVeto = /\b(?:usichapishe|usideploy|usifanye (?:deploy(?:ment)?|publish|uchapishaji)|bila (?:kuchapisha|kudeploy|kufanya deploy(?:ment)?)|(?:do not|don['’]t|never) (?:deploy|publish)|without (?:deploying|publishing)|no (?:deploy(?:ment)?s?|publishing))\b/;
const readOnly =
  /\b(?:usiandike|usifute|usitume|usibadili(?:she)?|usiguse|usihariri|usifanye(?! (?:deploy(?:ment)?|publish|uchapishaji)\b)|usijenge|bila (?:kubadilisha|kuhariri|kugusa|kuandika)|soma tu|eleza tu|maelezo tu|(?:only|just) (?:explain|review|inspect)|(?:do not|don['’]t|never) (?:change|edit|modify|touch|build|write|delete|send|make (?:any )?changes)|without (?:changing|editing|modifying)|read[- _]only|no (?:edits|changes)|keep (?:the )?(?:code|files|project) unchanged)\b/;
const editCommand = /^(?:(?:tafadhali|please|sasa|basi|naomba|je|can you|could you|unaweza|unaweza ku) )*(?:add|connect|integrate|change|make|fix|remove|replace|update|create|build|implement|move|redesign|ongeza|niongezee|badilisha|nibadilishie|rekebisha|boresha|weka|ondoa|futa|tengeneza|nitengenezee|jenga|nijengee|unganisha|kuunganisha|iunganishe|niunganishie|hamisha)\b/;
const buildRequest = /^(?:(?:tafadhali|please|sasa|basi|naomba|je|can you|could you|unaweza|unaweza ku) )*(?:(?:nahitaji|nataka|ningependa) (?:mfumo|tovuti|programu|application|app|website|dashboard|ukurasa)|i (?:need|want) (?:a|an|the) (?:system|booking system|website|web app|mobile app|app|application|dashboard|landing page))\b/;

export function resolveMode(input: string, mode: Mode = "auto") {
  const s = input.toLowerCase().replace(/\s+/g, " ").trim();
  if (mode === "ask" || mode === "plan") return mode;
  if (readOnly.test(s)) return "ask";
  const blocksPublication = publicationVeto.test(s);
  const clauses = blocksPublication ? s.split(/[.,;]+|\s+(?:lakini|but)\s+/) : [s];
  const requestsEdit = clauses.some(clause => editCommand.test(clause.trim()) || buildRequest.test(clause.trim()));
  if (mode === "edit") return blocksPublication && !requestsEdit ? "ask" : "edit";
  if (/^(plan\b|panga\b|(?:nipe|andaa|niandalie) (?:mpango|plan)|outline\b|make a plan)/.test(s)) return "plan";
  if (s.includes("?")) {
    const intent = systemIntent(input);
    if (!requestsEdit || (!intent.records && !intent.accounts)) return "ask";
  }
  return requestsEdit || systemOutcomeDirective(input) ? "edit" : "ask";
}

// A structural change is planned before any generated file is edited.
export function workspaceAction(input: string, mode: Mode = "auto", profile?: string | null) {
  const action = resolveMode(input, mode);
  if (action !== "edit" || profile === "static-supabase") return action;
  const { records, accounts } = systemIntent(input);
  return records || accounts ? "system-plan" : action;
}
