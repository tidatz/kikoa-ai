export const modes = ["auto", "ask", "plan", "edit"] as const;
export type Mode = typeof modes[number];

// Auto only writes on a clear action. Keep explicit read-only instructions binding.
export function resolveMode(input: string, mode: Mode = "auto") {
  const s = input.toLowerCase().replace(/\s+/g," ").trim();
  if (mode === "ask" || mode === "plan") return mode;
  if (/\b(usiandike|usifute|usitume|usichapishe|usibadili(?:she)?|usiguse|usihariri|usifanye|usijenge|bila (kubadilisha|kuhariri|kugusa)|do not (change|edit|modify|touch|build|write|delete|deploy|publish|send)|don['’]t (change|edit|modify|touch|build|write|delete|deploy|publish|send)|without (changing|editing)|read.only|no (edits|changes))\b/.test(s)) return "ask";
  if (mode === "edit") return mode;
  if (/^(plan\b|panga\b|(?:nipe|andaa|niandalie) (?:mpango|plan)|outline\b|make a plan)/.test(s)) return "plan";
  if (s.includes("?")) return "ask";
  return /^(?:(?:tafadhali|please|sasa) )*(?:add|change|make|fix|remove|replace|update|create|build|implement|move|redesign|ongeza|niongezee|badilisha|nibadilishie|rekebisha|boresha|weka|ondoa|futa|tengeneza|nitengenezee|jenga|nijengee|unganisha|hamisha)\b/.test(s) ? "edit" : "ask";
}
