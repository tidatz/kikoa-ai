import type { ModelRoute, RouteKey } from "../settings.ts";

type Cost = {input:number;output:number};
type Task = {route:RouteKey;shortAnswer?:boolean;images?:unknown[];documents?:unknown[]};
// Keep the configured vendor boundary and token ceiling. Never add a provider call.
export function chooseModel(call:Task, routes:Record<RouteKey,ModelRoute>, rates:Record<string,Cost>) {
  const primary=routes[call.route];
  if(call.route!=="review" || !call.shortAnswer || call.images?.length || call.documents?.length)return primary;
  const brief=routes.retrieval;
  if(!brief || brief.provider!==primary.provider || brief.maxOutputTokens<512 || brief.maxOutputTokens>primary.maxOutputTokens)return primary;
  const a=rates[primary.model], b=rates[brief.model];
  if(!a || !b || b.input>a.input || b.output>a.output)return primary;
  return brief;
}
export function conciseRequest(text:string) {
  return text.length<=180 && /\b(kwa ufupi|jibu fupi|sentensi moja|briefly|in short|one sentence|short answer)\b/i.test(text);
}

// A plan may have more steps than the configured call budget. Keep each step once, in order.
type Step = {title:string;description?:string;role?:string;files?:string[];seq?:number};
export function schedule(steps:Step[],max:number) {
  if(!Array.isArray(steps)||!steps.length||!Number.isInteger(max)||max<1)throw Error("The plan has no executable steps. Revise the brief and plan again.");
  if(steps.some(s=>typeof s?.title!=="string" || !s.title.trim() || (s.files!=null && (!Array.isArray(s.files)||s.files.some(p=>typeof p!=="string"))))) throw Error("Invalid implementation step. Please re-plan.");
  if(steps.length<=max)return steps;
  return Array.from({length:max},(_,i)=>{
    const group=steps.slice(Math.floor(i*steps.length/max),Math.floor((i+1)*steps.length/max));
    return {seq:i+1,role:group[0].role,title:group.map(s=>s.title).join(" · ").slice(0,160),
      description:group.map(s=>(s.role??"frontend")+" — "+s.title+"\n"+(s.description??"")).join("\n"),
      files:[...new Set(group.flatMap(s=>s.files??[]))]};
  });
}

// Reject incomplete multi-file replies before applying even the first operation.
export function completeBlocks(text:string){
  const count=(pattern:RegExp)=>text.match(pattern)?.length??0;
  return count(/<<<FILE path=/g)===count(/<<<END FILE>>>/g)
    && count(/<<<PATCH path=/g)===count(/<<<END PATCH>>>/g)
    && count(/<<<FIND>>>/g)===count(/<<<END EDIT>>>/g)
    && count(/<<<REPLACE>>>/g)===count(/<<<END EDIT>>>/g);
}
