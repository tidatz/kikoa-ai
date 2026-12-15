// Predefined inputs only. Never embed project data, credentials or user code in these files.
export const workflows = [
  ["Reading list","Book title","Author","Saved","Reading","Finished","Build a digital library with private reader accounts, book previews and verified purchase access."],
  ["Class register","Student reference","Class","Registered","Present","Excused","Create a school attendance tool with classes, private teacher access and date-based attendance reports."],
  ["Clinic queue","Ticket code","Department","Waiting","Called","Completed","Build a staff queue using anonymous tickets, restricted roles and a public number display. Do not collect clinical details."],
  ["Kitchen orders","Dish","Table","Received","Cooking","Served","Build a restaurant ordering app with a menu, kitchen tickets and table-by-table order history."],
  ["Property visits","Property","Visit date","Requested","Scheduled","Visited","Build a property catalogue with viewing requests, calendar availability and an agent dashboard."],
  ["Course progress","Lesson","Module","Queued","Studying","Complete","Build a learning platform with lesson progress, quizzes and instructor reports."],
  ["Support desk","Ticket","Team","Open","In progress","Resolved","Build a SaaS support desk with separate organizations, member roles and an audited ticket queue."],
  ["Campaign board","Campaign","Channel","Draft","Approved","Published","Build a marketing agency workspace with a client review portal and a content calendar."],
  ["Portfolio planner","Project","Discipline","Idea","In progress","Showcase","Build a personal portfolio with case studies, image galleries and project enquiries."],
  ["Delivery tracker","Parcel code","Zone","Picked up","In transit","Delivered","Build a delivery app with assigned couriers, receipt confirmation and a customer tracking page."],
  ["Expense log","Description","Amount in TZS","Planned","Spent","Reconciled","Build a private expense tracker with TZS amounts, monthly budgets and category totals."],
  ["Membership desk","Member code","Plan","Pending","Active","Expired","Build a subscription portal with membership expiry, paid access checks and renewal reminders."],
  ["Prompt library","Prompt","Category","Draft","Tested","Approved","Build an AI assistant with user-owned conversation history and a reusable prompt library. Require a configured AI provider."],
] as const;
export type Workflow=typeof workflows[number];
export type Format="React"|"Next.js"|"Expo";
export function component(w:Workflow,format:Format){
  const [name,first,second,...rest]=w;
  const mobile=format==="Expo",expense=second==="Amount in TZS";
  const logic=`
  const stages=${JSON.stringify(rest.slice(0,3))};
  const [rows,setRows]=useState([]);
  const [a,setA]=useState(""),[b,setB]=useState("");
  const [search,find]=useState("");
  const valid=a.trim() && b.trim() ${expense?'&& /^[1-9][0-9]{0,11}$/.test(b.trim())':''};
  function add(){
    if(!valid)return;
    setRows(old=>[...old,{a:a.trim(),b:b.trim(),stage:0}]);
    setA("");setB("");
  }
  const visible=rows.map((r,i)=>({...r,i})).filter(r=>(r.a+" "+r.b).toLowerCase().includes(search.toLowerCase()));
  function setStage(i,stage){setRows(old=>old.map((r,k)=>k===i?{...r,stage}:r))}
  const summary=${expense?'rows.filter(r=>r.stage>0).reduce((sum,r)=>sum+Number(r.b),0).toLocaleString()+" TZS spent"':'rows.length+" records"'};`;
  const fields=[[first,"a","setA"],[second,"b","setB"],["Search","search","find"]];
  const field=(i:number)=>{
    const [label,v,fn]=fields[i];
    return mobile?`<TextInput accessibilityLabel="${label}" placeholder="${label}" value={${v}} onChangeText={${fn}} style={{backgroundColor:"#fff",padding:14,borderRadius:12}} />`:`<input aria-label="${label}" placeholder="${label}" value={${v}} onChange={e=>${fn}(e.target.value)} style={{padding:12,borderRadius:10,border:"1px solid #c2c8dc"}} />`;
  };
  const content=mobile?`<ScrollView contentContainerStyle={{padding:24,paddingTop:60,gap:14,backgroundColor:"#f2f5ff",flexGrow:1}}>
    <Text style={{fontSize:28,fontWeight:"700"}}>${name}</Text><Text>{summary}</Text>
    ${field(0)}${field(1)}
    <Button title="Add" disabled={!valid} onPress={add} />
    ${field(2)}
    {visible.map(r=><View key={r.i} style={{backgroundColor:"white",borderRadius:14,padding:16,gap:8}}>
      <Text>{r.a} · {r.b}</Text><Text>{stages[r.stage]}</Text>
      {stages.map((s,i)=><Button key={s} title={s} disabled={r.stage===i} onPress={()=>setStage(r.i,i)}/>)}
    </View>)}
    <Text>Session only · Use sample data</Text>
  </ScrollView>`:`<main style={{maxWidth:680,margin:"40px auto",fontFamily:"system-ui",padding:20,display:"grid",gap:14}}>
    <h1>${name}</h1><strong>{summary}</strong>
    ${field(0)}${field(1)}
    <button type="button" style={{padding:12,background:"#4338ca",color:"#fff",border:0,borderRadius:12}} disabled={!valid} onClick={add}>Add</button>
    ${field(2)}
    {visible.map(r=><article key={r.i} style={{background:"#eff2ff",padding:14,borderRadius:12,overflowWrap:"anywhere"}}>
      <p>{r.a} · {r.b}</p>
      <select aria-label="Status" value={r.stage} onChange={e=>setStage(r.i,Number(e.target.value))}>
        {stages.map((s,i)=><option key={s} value={i}>{s}</option>)}
      </select>
    </article>)}
    <small>Session only · Use sample data</small>
  </main>`;
  return (format==="Next.js"?'"use client";\n':'')+'import React, {useState} from "react";\n'+(mobile?'import {ScrollView,View,Text,TextInput,Button} from "react-native";\n':'')+
    'export default function App(){'+logic+'\n  return ('+content+');\n}\n';
}

export const workflowId=(w:Workflow)=>"flow-"+w[0].toLowerCase().replaceAll(" ","-");
