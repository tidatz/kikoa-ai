// Detect explicit runtime requirements, not the mere presence of a form or a dashboard.
const visualOnly = /\b(?:frontend[ -]only|ui[ -]only|mockup only|visual mockup|static (?:demo|prototype)|muonekano tu|fomu ya mfano|hakuna backend|no backend|without (?:a )?(?:backend|database)|bila (?:backend|database)|no database)\b/i;
const negative = /\b(?:without|do not|don['’]t|never|no|bila|sitaki|usiongeze|usiweke|usiunganishe|usihifadhi|usijenge|sio|not|wala)\b.*?(?=[.,;!?\n]|\b(?:but|instead|lakini|badala yake)\b|$)/gi;

export function systemIntent(idea: unknown) {
  const result = { records: false, accounts: false };
  if (typeof idea !== "string" || visualOnly.test(idea)) return result;
  const positive = idea.replace(negative, " ").replace(/\s+/g, " ");
  result.records = /\b(?:full[ -]?stack|(?:booking|reservations?|inventory|stock management|order management) system|mfumo wa (?:booking|bookings|reservations?|kuhifadhi (?:nafasi|vyumba)|kuweka nafasi|kusimamia (?:oda|bidhaa|stock))|(?:connect|add|use|set up|integrate|unganisha|kuunganisha|iunganishe|niunganishie|ongeza|weka|tumia) (?:a |an |the )?(?:database|supabase|postgres(?:ql)?)|(?:persist|save|store|hifadhi|uhifadhi|vihifadhi|yahifadhiwe|kuhifadhi|zinahifadhi|ihifadhi|yahifadhi|unaohifadhi|inaohifadhi|kuhifadhia) (?:the |all |actual |real |taarifa za |data za )?(?:bookings?|reservations?|requests?|customers?|orders?|records?|data|oda|nafasi|vyumba|wateja|mauzo|miadi|maombi ya (?:nafasi|booking|malazi|vyumba))|(?:zuia|kuzuia|prevent) (?:double booking|booking mbili|nafasi mbili))\b/i.test(positive);
  result.accounts = /\b(?:(?:add|set up|enable|implement|require|with|ongeza|weka|washa|unganisha|na) (?:secure |real |staff |admin )?(?:authentication|sign[ -]?in|login|log[ -]?in)|(?:staff|admin|user) accounts|akaunti za (?:watumiaji|wahudumu|wafanyakazi|admin)|(?:staff|admin|mhudumu|wahudumu|wafanyakazi|mteja|mapokezi|wapokezi) (?:aingie|waingie|yaingie|kuingia|signs? in|logs? in))\b/i.test(positive);
  return result;
}

// In a workspace, “Zuri ihifadhi booking” is a requested outcome, not a capability
// question. Use the Kiswahili directive form, not a phrase embedded in a quote,
// an explanation request, a reported statement, or a question.
export function systemOutcomeDirective(message: string) {
  const normalized = message.trim().replace(/\s+/g, " ");
  if (/[?？"“”`]/.test(normalized) || /^(?:je|kwanini|kwa nini|jinsi|eleza|elezea|nieleze|nielezee|kagua|angalia|soma|onyesha|thibitisha|sema|uliza|explain|review|inspect|describe|why|how|can|could|does|is|the ai said)\b/i.test(normalized)) return false;
  const tokens = normalized.split(" ");
  const index = tokens.findIndex(t => /^(?:ihifadhi|uhifadhi|yahifadhi|vihifadhi|yahifadhiwe|aingie|waingie|yaingie)$/i.test(t));
  if (index < 1 || index > 6) return false;
  const prefix = tokens.slice(0,index);
  if (!prefix.every(t=>/^[\p{L}\p{N}][\p{L}\p{N}-]*$/u.test(t)) ||
      prefix.some(t=>/^(?:je|kama|kwamba|inasema|alisema|lilisema|itafanya|lazima|inaweza|unaweza|ili|kwa)$/i.test(t))) return false;
  const {records,accounts} = systemIntent(normalized);
  return records || accounts;
}
