// Use explicit product requests only. A share link or a brand name alone is not a backend requirement.
export function socialFeatures(idea: unknown) {
  if (typeof idea !== "string" || /\b(mockup|prototype|landing page|portfolio|ui only|frontend only|static demo|bila database|muonekano tu|no backend|no database)\b/i.test(idea)) return [];
  const positive = idea.replace(/\b(?:sitaki|bila|isipokuwa|sio|si kama|usiweke|usiongeze|not|no|without|except|don['’]t want|do not want)\b.*?(?=[,.;!?]|\b(?:lakini|badala yake|nataka|but|instead)\b|$)/gi, " ")
    .replace(/\b(whatsapp|telegram|twitter|twiter|instagram|x)(?:(?:\s*,\s*|\s+(?:au|na|or|and)\s+)(?:whatsapp|telegram|twitter|twiter|instagram|x)\b)+/gi,
      list => list.replace(/(?:\s*,\s*|\s+(?:au|na|or|and)\s+)/gi, " app kama "));
  const features: string[] = [];
  if (/\b(chat app|messaging app|instant messaging|real[- ]time chat|app ya (?:chat|ujumbe|mawasiliano)|kutuma ujumbe wa papo kwa papo|kutumiana ujumbe|private messaging|group chat|direct messages|ujumbe binafsi)\b/i.test(positive)) features.push("chat");
  if (/\b(social network|social media app|social feed|microblogging|mtandao wa kijamii|news feed|photo sharing app|machapisho ya jamii)\b/i.test(positive)) features.push("feed");
  for (const m of positive.matchAll(/\b(?:app(?:lication)?|platform|clone|tovuti|programu)\s+(?:(?:like|kama|similar to|ya)\s+)?(whatsapp|telegram|twitter|twiter|instagram|x)\b|\b(whatsapp|telegram|twitter|twiter|instagram)[ -](?:clone|style app)\b/gi)) {
    const brand = (m[1] || m[2]).toLowerCase();
    features.push(/^(whatsapp|telegram)$/.test(brand) ? "chat" : "feed");
    if (brand === "instagram") features.push("media");
  }
  if (features.length && /\b(photo sharing|image upload|upload photos|kutuma picha|kupakia picha|voice notes|video uploads)\b/i.test(positive)) features.push("media");
  return [...new Set(features)];
}

export function socialGuidance(features: string[]) {
  if (!features.length) return "";
  return "\nBuild an original multi-user web app with static-supabase. Plan Auth, SQL migrations, RLS and durable writes before styling. Use the signed-in user ID. Show disconnected, loading, empty and error states. Never claim a native build or tested delivery." +
    (features.includes("chat") ? "\nChat: implement conversation membership, participant-only read/write, sender validation, ordered history, realtime updates with reconnect, unsubscribe and deduplication by message ID. Prevent self-enrollment in private rooms." : "") +
    (features.includes("feed") ? "\nFeed: persist posts and requested interactions, paginate by creation time and ID, enforce visibility on reads and author-only edits and deletes." : "") +
    (features.includes("media") ? "\nMedia: implement storage uploads with size/type limits and storage policies matching record visibility. Use signed URLs for private media and clean up failed uploads." : "");
}

export function requireSocialBackend(requirements: any, features: string[]) {
  if (!features.length) return;
  requirements.auth = { ...requirements.auth, required: true };
  requirements.data = { ...requirements.data, persistenceRequired: true };
}
