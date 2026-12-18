// Detect explicit runtime requirements, not the mere presence of a form or a dashboard.
const visualOnly = /\b(?:frontend[ -]only|ui[ -]only|mockup only|visual mockup|static (?:demo|prototype)|muonekano tu|fomu ya mfano|hakuna backend|no backend|without (?:a )?(?:backend|database)|bila (?:backend|database)|no database)\b/i;
const negative = /\b(?:without|do not|don['’]t|never|no|bila|sitaki|usiongeze|usiweke|usiunganishe|usihifadhi|usijenge|sio|not|wala)\b.*?(?=[.,;!?\n]|\b(?:but|instead|lakini|badala yake)\b|$)/gi;

export function systemIntent(idea: unknown) {
  const result = { records: false, accounts: false };
  if (typeof idea !== "string" || visualOnly.test(idea)) return result;
  const positive = idea.replace(negative, " ").replace(/\s+/g, " ");
  result.records = /\b(?:full[ -]?stack|(?:booking|reservations?|inventory|stock management|order management) system|mfumo wa (?:booking|bookings|reservations?|kuhifadhi (?:nafasi|vyumba)|kuweka nafasi|kusimamia (?:oda|bidhaa|stock))|(?:connect|add|use|set up|integrate|unganisha|kuunganisha|iunganishe|niunganishie|ongeza|weka|tumia) (?:a |an |the )?(?:database|supabase|postgres(?:ql)?)|(?:persist|save|store|hifadhi|uhifadhi|kuhifadhi|zinahifadhi|ihifadhi|kuhifadhia) (?:the |all |actual |real |taarifa za |data za )?(?:bookings?|reservations?|requests?|customers?|orders?|records?|data|oda|nafasi|vyumba|wateja|mauzo|miadi)|(?:zuia|kuzuia|prevent) (?:double booking|booking mbili|nafasi mbili))\b/i.test(positive);
  result.accounts = /\b(?:(?:add|set up|enable|implement|require|with|ongeza|weka|washa|unganisha|na) (?:secure |real |staff |admin )?(?:authentication|sign[ -]?in|login|log[ -]?in)|(?:staff|admin|user) accounts|akaunti za (?:watumiaji|wahudumu|wafanyakazi|admin)|(?:staff|admin|mhudumu|wafanyakazi|mteja) (?:aingie|waingie|kuingia|signs? in|logs? in))\b/i.test(positive);
  return result;
}
