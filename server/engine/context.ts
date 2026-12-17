import { imagePathValid } from "../ai/project-image.ts";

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

// Reserve context for other files. Never substitute a partial file for the original on write.
export function fileContext(files:Record<string,string>,paths:string[],request:string,limit:number){
  const included:string[]=[],partial=new Set<string>();
  const tokens=[...new Set(request.toLowerCase().match(/[\p{L}\d_-]{4,}/gu)??[])].slice(-24);
  let remaining=limit;
  const ordered=[...new Set(paths)].filter(p=>Object.hasOwn(files,p));
  for(const [index,p] of ordered.entries()){
    if (imagePathValid(p)) {
      const hint = "--- " + p + " (generated image asset; reference this path, do not rewrite) ---";
      if (hint.length <= remaining) { included.push(hint); remaining -= hint.length; }
      continue;
    }
    const content=files[p],full="--- "+p+" ---\n"+content;
    if(full.length<=remaining){
      included.push(full);remaining-=full.length;continue;
    }
    const header="--- "+p+" (partial excerpt, PATCH only) ---\n";
    const size=Math.min(12000,Math.floor(remaining/Math.min(3,ordered.length-index)))-header.length;
    if(size<512)continue;
    let start=0,best=-1;
    const lower=content.toLowerCase();
    for(let i=0;i<lower.length;i+=Math.max(256,Math.floor(size/2))){
      const chunk=lower.slice(i,i+size);
      const score=tokens.reduce((n,word)=>n+Number(chunk.includes(word)),0);
      if(score>best){start=i;best=score}
    }
    const block=header+content.slice(start,start+size);
    partial.add(p);included.push(block);remaining-=block.length;
  }
  return {included,partial};
}

// Apply only to newly generated pages. Never rewrite an existing customer's viewport.
export function ensureViewport(html:string){
  if(/<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i.test(html))return html;
  return html.replace(/<head(?:\s[^>]*)?>/i,tag=>tag+'<meta name="viewport" content="width=device-width,initial-scale=1">');
}
