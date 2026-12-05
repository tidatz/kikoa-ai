import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

function element(dataset={}) {
  return {dataset,hidden:false,textContent:'',attrs:{},listeners:{},setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,v){this.listeners[k]=v;},click(){this.listeners.click?.();}};
}
async function script(name, context) {
  const html=await readFile(new URL('templates/'+name+'.html',import.meta.url),'utf8');
  assert.match(html,/name="viewport"/);
  const code=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(code,name+' has interactive code');
  vm.runInNewContext(code,context);
}

const food=[element({group:'chakula'}),element({group:'vinywaji'})];
const filters=[element({filter:'all'}),element({filter:'chakula'}),element({filter:'vinywaji'})];
await script('mgahawa',{document:{querySelectorAll(s){return s==='[data-filter]'?filters:food;}}});
filters[2].click(); assert.deepEqual(food.map(i=>i.hidden),[true,false]); assert.equal(filters[2].attrs['aria-pressed'],'true');
filters[0].click(); assert.deepEqual(food.map(i=>i.hidden),[false,false]);

const products=[element({name:'Chungu',price:'24000'}),element({name:'Kikombe',price:'15000'})];
const cartStatus=element(),cartCount=element(),clear=element();
await script('duka',{document:{querySelectorAll(){return products;},querySelector(s){return ({'[role=status]':cartStatus,'[data-count]':cartCount,'#clear':clear})[s];}}});
products[0].click(); products[1].click(); assert.equal(cartCount.textContent,2); assert.match(cartStatus.textContent,/39,000/);
clear.click(); assert.equal(cartCount.textContent,'0'); assert.equal(clear.disabled,true);

const form=element(), formStatus=element(), date=element();
form.elements={namedItem:()=>date}; form.querySelector=()=>formStatus;
const values={service:'Ubunifu wa tovuti',date:'2027-01-01',time:'11:30'};
await script('miadi',{document:{querySelector:()=>form},FormData:class{get(k){return values[k];}}});
let prevented=false; form.listeners.submit({preventDefault(){prevented=true;}});
assert.equal(prevented,true); assert.match(formStatus.textContent,/11:30.*hakuna miadi iliyotumwa/);
assert.match(date.min,/^\d{4}-\d{2}-\d{2}$/);
console.log('OK: menu filter, cart total and reset, booking demo without sending data.');
