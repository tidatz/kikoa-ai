import { templateHtml, TEMPLATE_CORE } from "./shared.ts";
import { stockroomSql } from "./stockroom-sql.ts";

const content = `<section class="panel"><h2>Inventory overview</h2><div class="metrics"><p>Active items <strong id="item-count">0</strong></p><p>Low stock <strong id="low-count">0</strong></p><p>Stock value <strong id="stock-value">TSh 0</strong></p></div>
<button id="stock-refresh" type="button">Refresh</button><p class="muted">Quantities change only through stock movements. This view shows up to 500 items and the latest 200 movements.</p></section>
<div class="two-column"><section class="panel"><h2 id="item-editor-title">Add an item</h2><form id="item-form">
<input type="hidden" name="id"><input type="hidden" name="version" value="0"><label>SKU<input name="sku" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,39}" maxlength="40" required></label>
<label>Item name<input name="name" maxlength="160" required></label><label>Reorder level<input name="reorder_level" type="number" min="0" max="1000000000" step="1" value="0" required></label>
<label>Unit cost (TZS)<input name="unit_cost_tzs" type="number" min="0" max="1000000000000" step="1" value="0" required></label>
<p class="muted">New items start with zero stock. Record a receipt to add opening stock.</p><button type="submit">Save item</button><button id="item-reset" type="button">Clear form</button></form></section>
<section class="panel"><h2>Record a stock movement</h2><form id="movement-form"><input type="hidden" name="id"><fieldset id="movement-fields"><legend class="sr-only">Stock movement details</legend>
<label>Item<select name="item_id" required><option value="">Choose an item</option></select></label><label>Movement<select name="direction"><option value="in">Stock in</option><option value="out">Stock out</option></select></label>
<label>Quantity<input name="quantity" type="number" min="1" max="1000000000" step="1" required></label><label>Reason<input name="reason" minlength="3" maxlength="500" placeholder="Opening stock, sale, return or correction" required></label>
<button type="submit">Record movement</button></fieldset></form><button id="another-movement" type="button" hidden>Record another movement</button>
<p class="muted">Saved movements cannot be edited or deleted. Use a new correcting movement when needed.</p></section></div>
<section class="panel"><h2>Items</h2><label>Find an item<input id="item-search" type="search" placeholder="Search SKU or item name"></label><label><input id="low-only" type="checkbox"> Show low stock only</label><div id="items" class="record-list"></div></section>
<section class="panel"><h2>Stock movement history</h2><div id="movements" class="record-list"></div></section>`;

export const STOCKROOM_APP = String.raw`import {createTemplateApp,requestId} from './template-core.js';
const $=id=>document.getElementById(id),itemForm=$('item-form'),movementForm=$('movement-form');
let items=[],movements=[];
const money=value=>'TSh '+BigInt(value||0).toLocaleString('en-TZ');
function node(tag,text){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;}
function button(text,action){const el=node('button',text);el.type='button';el.addEventListener('click',action);return el;}
function resetItem(){itemForm.reset();itemForm.elements.namedItem('id').value='';itemForm.elements.namedItem('version').value='0';$('item-editor-title').textContent='Add an item';}
function editItem(item){for(const key of ['id','version','sku','name','reorder_level','unit_cost_tzs'])itemForm.elements.namedItem(key).value=String(item[key]);$('item-editor-title').textContent='Edit item';itemForm.scrollIntoView({block:'center',behavior:'smooth'});}
function renderItems(){
 const target=$('items');target.replaceChildren();const term=$('item-search').value.trim().toLowerCase(),low=$('low-only').checked;
 for(const item of items.filter(i=>!i.archived&&[i.sku,i.name].join(' ').toLowerCase().includes(term)&&(!low||BigInt(i.quantity)<=BigInt(i.reorder_level)))){
  const row=node('article');row.append(node('h3',item.sku+' · '+item.name),node('p',String(item.quantity)+' in stock · Reorder at '+item.reorder_level+' · '+money(item.unit_cost_tzs)+' per unit'));
  if(BigInt(item.quantity)<=BigInt(item.reorder_level))row.append(node('strong','Low stock'));
  const archive=button('Archive item',()=>app.run(async()=>{if(!confirm('Archive this zero-stock item? Its movement history will remain.'))return;await app.rpc('stockroom_archive_item',{p_id:item.id,p_expected_version:item.version});await load();app.message('Item archived.');}));
  archive.disabled=BigInt(item.quantity)!==0n;archive.title=archive.disabled?'Stock must be zero before archiving.':'';
  row.append(button('Edit item',()=>editItem(item)),archive);target.append(row);
 }
 if(!target.children.length)target.append(node('p','No active items match this view.'));
}
function render(){
 const active=items.filter(i=>!i.archived);$('item-count').textContent=String(active.length);$('low-count').textContent=String(active.filter(i=>BigInt(i.quantity)<=BigInt(i.reorder_level)).length);
 $('stock-value').textContent=money(active.reduce((total,i)=>total+BigInt(i.quantity)*BigInt(i.unit_cost_tzs),0n));
 const select=movementForm.elements.namedItem('item_id'),selected=select.value;select.replaceChildren();const blank=node('option','Choose an item');blank.value='';select.append(blank);
 for(const item of active){const option=node('option',item.sku+' · '+item.name);option.value=item.id;select.append(option);}select.value=selected;
 renderItems();const history=$('movements');history.replaceChildren();
 for(const movement of movements){const item=items.find(i=>i.id===movement.item_id),row=node('article');row.append(node('h3',(item?.sku||movement.item_id)+' · '+(BigInt(movement.delta)>0n?'+':'')+movement.delta),node('p',movement.reason),node('p','Balance after: '+movement.quantity_after+' · '+new Date(movement.created_at).toLocaleString()),node('small','Reference '+movement.id));history.append(row);}
 if(!movements.length)history.append(node('p','No stock movements yet.'));
}
async function load(){[items,movements]=await Promise.all([app.list('stockroom_items?select=*&order=updated_at.desc&limit=500'),app.list('stockroom_movements?select=*&order=created_at.desc&limit=200')]);render();}
const app=createTemplateApp({onReady:load,onLogout:()=>{items=[];movements=[];resetItem();movementForm.reset();movementForm.elements.namedItem('id').value='';$('movement-fields').disabled=false;$('another-movement').hidden=true;render();}});
itemForm.addEventListener('submit',event=>{event.preventDefault();app.run(async()=>{
 const values=new FormData(itemForm),payload={p_sku:String(values.get('sku')).trim().toUpperCase(),p_name:String(values.get('name')).trim(),p_reorder_level:Number(values.get('reorder_level')),p_unit_cost_tzs:Number(values.get('unit_cost_tzs'))};
 if(!Number.isSafeInteger(payload.p_reorder_level)||payload.p_reorder_level<0||payload.p_reorder_level>1000000000||!Number.isSafeInteger(payload.p_unit_cost_tzs)||payload.p_unit_cost_tzs<0||payload.p_unit_cost_tzs>1000000000000)throw Error('Use whole numbers within the displayed item limits.');
 const id=String(values.get('id'))||await requestId('stockroom-item',payload);itemForm.elements.namedItem('id').value=id;
 const row=await app.rpc('stockroom_save_item',{p_id:id,...payload,p_expected_version:Number(values.get('version'))});itemForm.elements.namedItem('version').value=String(row.version);
 await load();resetItem();app.message('Item saved. Use a stock movement to change its quantity.');
});});
movementForm.addEventListener('submit',event=>{event.preventDefault();app.run(async()=>{
 if($('movement-fields').disabled)return;const values=new FormData(movementForm),quantity=Number(values.get('quantity'));
 if(!Number.isSafeInteger(quantity)||quantity<1||quantity>1000000000)throw Error('Enter a whole quantity between 1 and 1,000,000,000.');
 const payload={p_item_id:String(values.get('item_id')),p_delta:values.get('direction')==='out'?-quantity:quantity,p_reason:String(values.get('reason')).trim()};
 const id=String(values.get('id'))||await requestId('stockroom-movement',payload);movementForm.elements.namedItem('id').value=id;
 const movement=await app.rpc('stockroom_move',{p_id:id,...payload});
 $('movement-fields').disabled=true;$('another-movement').hidden=false;await load();app.message('Movement saved. Reference '+movement.id+'.');
});});
$('another-movement').addEventListener('click',()=>{
 // A deliberate new movement may have identical details. Clear the previous retry identity only here.
 location.replace('#');movementForm.reset();movementForm.elements.namedItem('id').value='';$('movement-fields').disabled=false;$('another-movement').hidden=true;app.message('Enter the details for a new stock movement.');
});
$('item-reset').addEventListener('click',resetItem);$('item-search').addEventListener('input',renderItems);$('low-only').addEventListener('change',renderItems);$('stock-refresh').addEventListener('click',()=>app.run(load));
`;

export function stockroomFiles(ownerEmail: string): Record<string, string> {
  return {
    "index.html": templateHtml({ id: "stockroom", title: "Stockroom", subtitle: "Clear stock levels, traceable movements and reorder alerts.", content }),
    "app.js": STOCKROOM_APP,
    "template-core.js": TEMPLATE_CORE,
    "supabase/migrations/0001_stockroom.sql": stockroomSql(ownerEmail),
  };
}
