export const RELAY_CLIENT = String.raw`import { createTemplateApp, requestId, clearRequestId } from "./template-core.js";
const byId = id => document.getElementById(id);
const node = (tag,text) => { const el=document.createElement(tag); if(text!==undefined) el.textContent=text; return el; };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let snapshot={workflows:[],runs:[],tasks:[],events:[],schedules:[]};
function pendingRun() {
  try { const pending=JSON.parse(new URLSearchParams(location.hash.slice(1)).get("relay_pending") || "null");
    return pending && UUID.test(pending.workflow_id) && UUID.test(pending.run_id) ? pending : null;
  } catch { return null; }
}
function savePending(value) { const params=new URLSearchParams(location.hash.slice(1)); params.set("relay_pending",JSON.stringify(value)); location.replace("#"+params); }
function step(kind="create_task",text="") {
  const row=node("div"); row.className="relay-step";
  const kindLabel=node("label","Action"), select=node("select"); select.className="relay-kind";
  for(const [value,label] of [["create_task","Create a task"],["append_event","Append an event"]]) { const option=node("option",label);option.value=value;select.append(option); } select.value=kind;kindLabel.append(select);
  const textLabel=node("label","Text"), input=node("input");input.className="relay-text";input.value=text;input.maxLength=300;input.required=true;textLabel.append(input);
  const remove=node("button","Remove action");remove.type="button";remove.addEventListener("click",()=>{if(byId("relay-steps").childElementCount>1)row.remove();});
  row.append(kindLabel,textLabel,remove);byId("relay-steps").append(row);
}
function clearEditor() {byId("relay-editor").reset();byId("relay-editor").elements.namedItem("id").value="";byId("relay-steps").replaceChildren();step();}
async function runWorkflow(workflow,again=false) {
  let pending=pendingRun();
  if(again || pending?.workflow_id!==workflow.id) {
    const run_id=await requestId("relay-run",{workflow_id:workflow.id,intent:crypto.randomUUID()});
    pending={workflow_id:workflow.id,run_id};savePending(pending);
  }
  const receipt=await app.rpc("relay_run_workflow",{p_workflow_id:workflow.id,p_run_id:pending.run_id});
  if(receipt?.run_id!==pending.run_id || receipt.workflow_id!==workflow.id || !["succeeded","failed"].includes(receipt.status) || !Array.isArray(receipt.results))throw Error("The run receipt could not be verified. Keep this page and retry.");
  await refresh();
  app.message(receipt.status==="succeeded" ? "Run completed. "+receipt.results.length+" database action(s) saved. Reference "+receipt.run_id : "Run failed. No action effects were saved. Reference "+receipt.run_id,receipt.status!=="succeeded");
}
function render() {
  const list=byId("relay-workflows");list.replaceChildren();
  const choose=byId("relay-schedule").elements.namedItem("workflow"),selected=choose.value;choose.replaceChildren();
  const pending=pendingRun();
  for(const workflow of snapshot.workflows) {
    const row=node("article"),copy=node("div");copy.append(node("strong",workflow.name),node("p",workflow.steps.map(s=>s.kind==="create_task"?"Task: "+s.text:"Event: "+s.text).join(" → ")));
    const edit=node("button","Edit");edit.type="button";edit.addEventListener("click",()=>{const form=byId("relay-editor");form.elements.namedItem("id").value=workflow.id;form.elements.namedItem("name").value=workflow.name;form.elements.namedItem("active").value=String(workflow.active);byId("relay-steps").replaceChildren();for(const s of workflow.steps)step(s.kind,s.text);});
    const receipt=pending?.workflow_id===workflow.id?snapshot.runs.find(r=>r.run_id===pending.run_id):null;
    const again=!!receipt,run=node("button",again?"Run again":pending?.workflow_id===workflow.id?"Retry run":"Run workflow");run.type="button";run.disabled=!workflow.active && (pending?.workflow_id!==workflow.id || again);
    run.addEventListener("click",()=>app.run(()=>runWorkflow(workflow,again)));row.append(copy,node("span",workflow.active?"Active":"Paused"),edit,run);list.append(row);
    const option=node("option",workflow.name);option.value=workflow.id;choose.append(option);
  }
  if(snapshot.workflows.some(w=>w.id===selected))choose.value=selected;
  if(!snapshot.workflows.length)list.append(node("p","Save your first workflow above."));
  const schedules=byId("relay-schedules");schedules.replaceChildren();
  for(const schedule of snapshot.schedules) {
    const workflow=snapshot.workflows.find(w=>w.id===schedule.workflow_id),row=node("article"),edit=node("button","Edit schedule");edit.type="button";
    edit.addEventListener("click",()=>{const form=byId("relay-schedule");form.elements.namedItem("workflow").value=schedule.workflow_id;form.elements.namedItem("minutes").value=String(schedule.every_minutes);const date=new Date(schedule.next_run_at);date.setMinutes(date.getMinutes()-date.getTimezoneOffset());form.elements.namedItem("next").value=date.toISOString().slice(0,16);form.elements.namedItem("enabled").value=String(schedule.enabled);});
    row.append(node("span",(workflow?.name||"Workflow")+" · every "+schedule.every_minutes+" minutes · next "+new Date(schedule.next_run_at).toLocaleString()+" · "+(schedule.enabled?"Enabled":"Disabled")),edit);schedules.append(row);
  }
  if(!snapshot.schedules.length)schedules.append(node("p","No schedules saved. Nothing runs in the background."));
  const runs=byId("relay-runs");runs.replaceChildren();
  for(const run of snapshot.runs) {const row=node("article"),copy=node("div");copy.append(node("strong",run.status),node("p",run.run_id),node("p",new Date(run.created_at).toLocaleString()+" · "+run.results.length+" action(s) saved"));if(run.status==="failed")copy.append(node("p","All action effects were rolled back. Error code: "+run.error_code));row.append(copy);runs.append(row);}
  if(!snapshot.runs.length)runs.append(node("p","No workflow has run yet."));
  const tasks=byId("relay-tasks");tasks.replaceChildren();
  for(const task of snapshot.tasks){const row=node("article"),button=node("button",task.status==="open"?"Mark done":"Reopen");button.type="button";button.addEventListener("click",()=>app.run(async()=>{await app.rpc("relay_set_task_status",{p_id:task.id,p_status:task.status==="open"?"done":"open"});await refresh();app.message("Task updated.");}));row.append(node("span",task.title+" · "+task.status),button);tasks.append(row);}
  if(!snapshot.tasks.length)tasks.append(node("p","Workflow-created tasks will appear here."));
  const events=byId("relay-events");events.replaceChildren();for(const event of snapshot.events){const row=node("article");row.append(node("span",event.message),node("small",new Date(event.created_at).toLocaleString()));events.append(row);}if(!snapshot.events.length)events.append(node("p","No events saved yet."));
}
async function refresh(){snapshot=await app.rpc("relay_snapshot");render();}
let app;
app=createTemplateApp({onReady:async()=>{await Promise.resolve();await refresh();},onLogout:()=>{snapshot={workflows:[],runs:[],tasks:[],events:[],schedules:[]};render();clearEditor();}});
byId("relay-add-step").addEventListener("click",()=>{if(byId("relay-steps").childElementCount<10)step();else app.message("A workflow supports up to 10 actions.",true);});
byId("relay-new").addEventListener("click",()=>{clearEditor();clearRequestId("relay-workflow");});
byId("relay-editor").addEventListener("submit",event=>{event.preventDefault();const form=event.currentTarget,values=new FormData(form);app.run(async()=>{
  const payload={p_name:String(values.get("name")).trim(),p_active:values.get("active")==="true",p_steps:[...byId("relay-steps").children].map(row=>({kind:row.querySelector(".relay-kind").value,text:row.querySelector(".relay-text").value.trim()}))};
  const id=String(values.get("id")||"")||await requestId("relay-workflow",payload),saved=await app.rpc("relay_save_workflow",{p_id:id,...payload});
  if(saved!==id)throw Error("Workflow save was not verified.");form.elements.namedItem("id").value=id;await refresh();app.message("Workflow saved. It runs when you explicitly run it or execute due workflows.");
});});
byId("relay-schedule").addEventListener("submit",event=>{event.preventDefault();const values=new FormData(event.currentTarget);app.run(async()=>{
  const next=new Date(String(values.get("next")));if(!Number.isFinite(+next))throw Error("Choose a valid next due time.");
  await app.rpc("relay_save_schedule",{p_workflow_id:values.get("workflow"),p_every_minutes:Number(values.get("minutes")),p_next_run_at:next.toISOString(),p_enabled:values.get("enabled")==="true"});
  await refresh();app.message("Schedule saved. Use Run due workflows now to execute due work.");
});});
byId("relay-run-due").addEventListener("click",()=>app.run(async()=>{const receipts=await app.rpc("relay_run_due",{p_limit:10});if(!Array.isArray(receipts))throw Error("Due-run result was not verified.");await refresh();const failed=receipts.filter(r=>r.status==="failed").length;app.message(receipts.length+" due workflow(s) executed; "+failed+" failed. Review the persisted run history.",failed>0);}));
clearEditor();
`;
