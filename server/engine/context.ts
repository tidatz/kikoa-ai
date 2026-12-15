// Rank paths deterministically. Large edits can proceed even when retrieval is unavailable.
export function rankPaths(files: Record<string,string>, request:string) {
  const words = new Set(request.toLowerCase().match(/[\p{L}\d_-]{3,}/gu) ?? []);
  return Object.keys(files).map(path => {
    const name = path.toLowerCase();
    const tokens = new Set(files[path].slice(0,16000).toLowerCase().match(/[\p{L}\d_-]{3,}/gu));
    let score = name === "index.html" ? 2 : name === "styles.css" ? 1 : 0;
    for (const w of words) score += name.includes(w) ? 8 : tokens.has(w) ? 1 : 0;
    return {path,score};
  }).sort((a,b)=>b.score-a.score).map(x=>x.path);
}
export function limitedOutput(error: unknown) {
  return error instanceof Error && /output hit the token limit/i.test(error.message);
}
