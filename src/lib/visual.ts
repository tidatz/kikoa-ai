// Preserve the original source and offsets. Skip raw text, templates and complex nodes.
export type Piece = {start:number;end:number;open:string;tag:string;text:string;close:string};
export function pieces(html:string):Piece[] {
  const out:Piece[]=[];
  const tokens=/<!--[\s\S]*?-->|<([a-z][\w:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>|<\/([a-z][\w:-]*)\s*>/gi;
  const ignore:string[]=[];
  let start=0,open="",tag="";
  for (let match; (match=tokens.exec(html));) {
    const name=(match[1]||match[2]||"").toLowerCase();
    if(ignore.length){
      if(match[2] && name===ignore.at(-1)) ignore.pop();
      else if(match[1] && name==="template" && ignore.at(-1)==="template")ignore.push(name);
      continue;
    }
    if(match[2] && tag && name===tag){
      const text=html.slice(start+open.length,match.index);
      if(text.trim() && !/[<>]/.test(text) && text.length<=1200) out.push({start,end:tokens.lastIndex,open,tag,text,close:match[0]});
    }
    tag="";
    if(match[1] && /^(head|script|style|textarea|template|svg|noscript|iframe|math|title|xmp|select)$/.test(name))ignore.push(name);
    else if(match[1] && /^(h[1-6]|p|button|label|span|a|li|strong|small|blockquote|summary|legend|figcaption)$/.test(name)){
      start=match.index;open=match[0];tag=name;
    }
  }
  return out;
}
export function patchPiece(source:string, p:Piece, text:string|null, color:string, size:number) {
  if(source.slice(p.start,p.end)!==p.open+p.text+p.close) throw Error("Refresh the page before editing.");
  if(color && !/^#[0-9a-f]{6}$/i.test(color))throw Error("Invalid color");
  if(size && (!Number.isInteger(size)||size<10||size>96))throw Error("Invalid font size");
  if(text!==null && (!text.trim() || text.length>1200))throw Error("Use 1–1200 characters.");
  const value=text===null?p.text:text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  let open=p.open;
  const style=(color?"color:"+color+";":"")+(size?"font-size:"+size+"px;":"");
  if(style){
    // Only operate on complete quoted attributes, never substrings of another value.
    const attrs=/\s+([^\s"'=<>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g;
    const found=[...open.matchAll(attrs)].find(m=>m[1].toLowerCase()==="style");
    if(found){
      if(!/^["']/.test(found[2]??""))throw Error("Open Code to edit an unquoted style.");
      const pos=found.index!+found[0].length-1;
      open=open.slice(0,pos)+";"+style+open.slice(pos);
    }else open=open.slice(0,-1)+' style="'+style+'">';
  }
  return source.slice(0,p.start)+open+value+p.close+source.slice(p.end);
}
