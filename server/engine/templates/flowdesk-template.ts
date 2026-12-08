import { templateHtml, TEMPLATE_CORE } from "./shared.ts";
import { flowdeskSql } from "./flowdesk-sql.ts";

const content = `<section class="panel"><h2>Sales overview</h2><div class="metrics"><p>Active contacts <strong id="contact-count">0</strong></p><p>Open pipeline <strong id="pipeline-value">TSh 0</strong></p><p>Won deals <strong id="won-count">0</strong></p></div>
<button id="crm-refresh" type="button">Refresh</button><p class="muted">Showing up to 500 active contacts and deals. Archived records remain in your database.</p></section>
<div class="two-column"><section class="panel"><h2 id="contact-editor-title">Add a contact</h2>
<form id="contact-form"><input type="hidden" name="id"><input type="hidden" name="version" value="0">
<label>Full name<input name="full_name" maxlength="120" required></label><label>Company<input name="company" maxlength="160"></label>
<label>Email<input name="email" type="email" maxlength="254"></label><label>Phone<input name="phone" type="tel" maxlength="40"></label>
<label>Notes<textarea name="notes" maxlength="4000" rows="3"></textarea></label>
<button type="submit">Save contact</button><button id="contact-reset" type="button">Clear form</button></form></section>
<section class="panel"><h2>Contacts</h2><label>Find a contact<input id="contact-search" type="search" placeholder="Name, company or email"></label><div id="contacts" class="record-list"></div></section></div>
<div class="two-column"><section class="panel"><h2 id="deal-editor-title">Add a deal</h2>
<form id="deal-form"><input type="hidden" name="id"><input type="hidden" name="version" value="0">
<label>Contact<select name="contact_id" required><option value="">Choose a contact</option></select></label>
<label>Deal title<input name="title" maxlength="160" required></label><label>Value (TZS)<input name="value_tzs" type="number" min="0" max="1000000000000" step="1" required></label>
<label>Stage<select name="stage"><option value="new">New</option><option value="qualified">Qualified</option><option value="proposal">Proposal</option><option value="won">Won</option><option value="lost">Lost</option></select></label>
<label>Next follow-up<input name="next_follow_up" type="date"></label><label>Notes<textarea name="notes" maxlength="4000" rows="3"></textarea></label>
<button type="submit">Save deal</button><button id="deal-reset" type="button">Clear form</button></form></section>
<section class="panel"><h2>Sales pipeline</h2><label>Stage filter<select id="deal-filter"><option value="">All stages</option><option value="new">New</option><option value="qualified">Qualified</option><option value="proposal">Proposal</option><option value="won">Won</option><option value="lost">Lost</option></select></label><div id="deals" class="record-list"></div></section></div>`;

export const FLOWDESK_APP = String.raw`import {createTemplateApp,requestId} from './template-core.js';
const $=id=>document.getElementById(id);
const contactForm=$('contact-form'),dealForm=$('deal-form');
let contacts=[],deals=[];
const labels={new:'New',qualified:'Qualified',proposal:'Proposal',won:'Won',lost:'Lost'};
const money=value=>'TSh '+BigInt(value||0).toLocaleString('en-TZ');
function node(tag,text){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;}
function button(text,action){const el=node('button',text);el.type='button';el.addEventListener('click',action);return el;}
function reset(form,title,text){form.reset();form.elements.namedItem('id').value='';form.elements.namedItem('version').value='0';$(title).textContent=text;}
function fill(form,row,title,text){for(const [key,value] of Object.entries(row)){const field=form.elements.namedItem(key);if(field)field.value=value??'';}$(title).textContent=text;form.scrollIntoView({block:'center',behavior:'smooth'});}
function renderContacts(){
 const target=$('contacts');target.replaceChildren();const term=$('contact-search').value.trim().toLowerCase();
 for(const contact of contacts.filter(c=>[c.full_name,c.company,c.email,c.phone].join(' ').toLowerCase().includes(term))){
  const row=node('article'),title=node('h3',contact.full_name),details=node('p',[contact.company,contact.email,contact.phone].filter(Boolean).join(' · '));
  row.append(title,details);if(contact.notes)row.append(node('p',contact.notes));
  row.append(button('Edit contact',()=>fill(contactForm,contact,'contact-editor-title','Edit contact')),
   button('Archive contact',()=>app.run(async()=>{if(!confirm('Archive this contact? Linked deals must be archived first.'))return;await app.rpc('flowdesk_archive_contact',{p_id:contact.id,p_expected_version:contact.version});await load();app.message('Contact archived. Its history is retained.');})));
  target.append(row);
 }
 if(!target.children.length)target.append(node('p',term?'No matching contacts.':'No contacts yet. Add your first contact.'));
}
function renderDeals(){
 const target=$('deals');target.replaceChildren();const stage=$('deal-filter').value;
 for(const deal of deals.filter(d=>!stage||d.stage===stage)){
  const row=node('article'),contact=contacts.find(c=>c.id===deal.contact_id);
  row.append(node('h3',deal.title),node('p',(contact?.full_name||'Contact')+' · '+labels[deal.stage]+' · '+money(deal.value_tzs)));
  if(deal.next_follow_up)row.append(node('p','Follow up: '+deal.next_follow_up));
  if(deal.notes)row.append(node('p',deal.notes));
  row.append(button('Edit deal',()=>fill(dealForm,deal,'deal-editor-title','Edit deal')),
   button('Archive deal',()=>app.run(async()=>{if(!confirm('Archive this deal? Its history will remain in the database.'))return;await app.rpc('flowdesk_archive_deal',{p_id:deal.id,p_expected_version:deal.version});await load();app.message('Deal archived.');})));
  target.append(row);
 }
 if(!target.children.length)target.append(node('p','No deals in this view.'));
}
function render(){
 $('contact-count').textContent=String(contacts.length);$('won-count').textContent=String(deals.filter(d=>d.stage==='won').length);
 $('pipeline-value').textContent=money(deals.filter(d=>!['won','lost'].includes(d.stage)).reduce((total,d)=>total+BigInt(d.value_tzs),0n));
 const select=dealForm.elements.namedItem('contact_id'),selected=select.value;select.replaceChildren();
 const blank=node('option','Choose a contact');blank.value='';select.append(blank);
 for(const contact of contacts){const option=node('option',contact.full_name);option.value=contact.id;select.append(option);}select.value=selected;
 renderContacts();renderDeals();
}
async function load(){[contacts,deals]=await Promise.all([app.list('flowdesk_contacts?select=*&archived=eq.false&order=updated_at.desc&limit=500'),app.list('flowdesk_deals?select=*&archived=eq.false&order=updated_at.desc&limit=500')]);render();}
const app=createTemplateApp({onReady:load,onLogout:()=>{contacts=[];deals=[];reset(contactForm,'contact-editor-title','Add a contact');reset(dealForm,'deal-editor-title','Add a deal');render();}});
contactForm.addEventListener('submit',event=>{event.preventDefault();app.run(async()=>{
 const values=new FormData(contactForm);const payload={p_full_name:String(values.get('full_name')).trim(),p_company:String(values.get('company')).trim(),p_email:String(values.get('email')).trim().toLowerCase(),p_phone:String(values.get('phone')).trim(),p_notes:String(values.get('notes'))};
 const id=String(values.get('id'))||await requestId('flowdesk-contact',payload);contactForm.elements.namedItem('id').value=id;
 const row=await app.rpc('flowdesk_save_contact',{p_id:id,...payload,p_expected_version:Number(values.get('version'))});
 contactForm.elements.namedItem('version').value=String(row.version);await load();reset(contactForm,'contact-editor-title','Add a contact');app.message('Contact saved.');
});});
dealForm.addEventListener('submit',event=>{event.preventDefault();app.run(async()=>{
 const values=new FormData(dealForm);const payload={p_contact_id:String(values.get('contact_id')),p_title:String(values.get('title')).trim(),p_value_tzs:Number(values.get('value_tzs')),p_stage:String(values.get('stage')),p_next_follow_up:values.get('next_follow_up')||null,p_notes:String(values.get('notes'))};
 if(!Number.isSafeInteger(payload.p_value_tzs)||payload.p_value_tzs<0||payload.p_value_tzs>1000000000000)throw Error('Enter a whole-number value between 0 and 1,000,000,000,000 TZS.');
 const id=String(values.get('id'))||await requestId('flowdesk-deal',payload);dealForm.elements.namedItem('id').value=id;
 const row=await app.rpc('flowdesk_save_deal',{p_id:id,...payload,p_expected_version:Number(values.get('version'))});
 dealForm.elements.namedItem('version').value=String(row.version);await load();reset(dealForm,'deal-editor-title','Add a deal');app.message('Deal saved.');
});});
$('contact-reset').addEventListener('click',()=>reset(contactForm,'contact-editor-title','Add a contact'));
$('deal-reset').addEventListener('click',()=>reset(dealForm,'deal-editor-title','Add a deal'));
$('contact-search').addEventListener('input',renderContacts);$('deal-filter').addEventListener('change',renderDeals);
$('crm-refresh').addEventListener('click',()=>app.run(load));
`;

export function flowdeskFiles(ownerEmail: string): Record<string, string> {
  return {
    "index.html": templateHtml({ id: "flowdesk", title: "Flowdesk", subtitle: "Contacts, follow-ups and a clear sales pipeline.", content }),
    "app.js": FLOWDESK_APP,
    "template-core.js": TEMPLATE_CORE,
    "supabase/migrations/0001_flowdesk.sql": flowdeskSql(ownerEmail),
  };
}
