import { furniture, shopHero, shopStyles } from "./starter-art.ts";
import { barazaPage } from "./baraza.ts";
import { ENTRY_TEMPLATES, type EntryTemplate } from "./entry-templates.ts";
export type StarterId = EntryTemplate["id"];

const colors: Record<Exclude<StarterId, "baraza">, [string,string,string]> = {
 soko:["#fffaf3","#362a23","#8c391a"],zuri:["#faf9f3","#132f2a","#085951"],
 stockroom:["#ecf4f5","#163439","#085951"],flowdesk:["#f1edfa","#221940","#6549ba"],
 relay:["#ecf2fc","#122842","#265eaa"],payline:["#eff5fa","#122f44","#17698a"]
};
const body: Record<Exclude<StarterId, "baraza">,string> = {
 soko: '<section aria-label="Collection"><h2>The collection</h2><div class="list"><article><span>Amber lounge chair</span><strong>TSh 690,000</strong><button data-add="690000">Add to cart</button></article><article><span>Canvas ottoman</span><strong>TSh 310,000</strong><button data-add="310000">Add to cart</button></article><article><span>Oak side table</span><strong>TSh 240,000</strong><button data-add="240000">Add to cart</button></article></div><h2>Your cart</h2><div id="basket"></div><p id="result" role="status">Your cart is empty.</p><button id="clear" hidden>Clear cart</button></section>',
 zuri: '<section><h2>Find your room</h2><form id="rooms"><label>Check-in<input name="arrival" type="date" required></label><label>Check-out<input name="departure" type="date" required></label><label>Guests<select><option>1 guest</option><option>2 guests</option><option>3 guests</option><option>4 guests</option></select></label><label>Room<select name="rate"><option value="190000">Garden Room</option><option value="285000">Ocean Suite</option></select></label><button>Estimate stay</button></form><p id="result" role="status"></p><div class="list"><article><span>Garden Room</span><strong>TSh 190,000 / night</strong></article><article><span>Ocean Suite</span><strong>TSh 285,000 / night</strong></article></div></section>',
 stockroom: '<section><h2>Inventory</h2><label>Find an item<input id="filter" type="search" placeholder="Search by SKU or name"></label><div class="list"><article><span>WH-100 · Wireless Headphones</span><strong data-qty>342</strong><button data-stock>Add unit</button></article><article><span>DC-200 · Desk Chair</span><strong data-qty>28</strong><button data-stock>Add unit</button></article><article><span>LS-300 · Laptop Stand</span><strong data-qty>0</strong><button data-stock>Add unit</button></article></div></section>',
 flowdesk: '<section><h2>Sales pipeline</h2><label>Filter by stage<select id="stage"><option value="">All stages</option><option>Won</option><option>In progress</option><option>New</option></select></label><div class="list"><article data-stage="Won"><span>Website redesign</span><strong>Won</strong></article><article data-stage="In progress"><span>Mobile app</span><strong>In progress</strong></article><article data-stage="New"><span>Brand website</span><strong>New</strong></article></div></section>',
 relay: '<section><h2>New order workflow</h2><ol><li>Trigger: Order created</li><li>Action: Create packing task</li><li>Action: Append an event</li></ol><button id="run">Run sample order</button><p id="result" role="status"></p></section>',
 payline: '<section><h2>Order #1024</h2><p>Total · TSh 45,000</p><form id="checkout"><label>Payment method<select name="method" required><option value="">Choose a method</option><option>Mobile money</option><option>Card</option></select></label><button>Review payment</button></form><p id="result" role="status">This starter does not collect payment details or charge money.</p></section>'
};
const behavior: Record<Exclude<StarterId, "baraza">,string> = {
 soko: `
const basket = document.querySelector("#basket");
const items = new Map();
const money = n => "TSh "+n.toLocaleString("en-TZ");
function updateCart(){
  let total=0,count=0;
  basket.replaceChildren();
  for(const [button,qty] of items){
    const name=button.closest("article").querySelector("span").textContent;
    const amount=Number(button.dataset.add)*qty;
    total+=amount;count+=qty;
    const line=document.createElement("div"),label=document.createElement("span"),remove=document.createElement("button");
    label.textContent=name+" × "+qty+" · "+money(amount);
    remove.textContent="Remove one";
    remove.setAttribute("aria-label","Remove one "+name);
    remove.onclick=()=>{
      if(qty===1)items.delete(button);else items.set(button,qty-1);
      updateCart();
      (basket.querySelector("button")||button).focus();
    };
    line.append(label,remove);basket.append(line);
  }
  document.querySelector("#result").textContent=count?count+" item(s) in cart · "+money(total):"Your cart is empty.";
  document.querySelector("#clear").hidden=!count;
}
document.querySelector("#clear").onclick=()=>{items.clear();updateCart();document.querySelector("[data-add]").focus()};
document.querySelectorAll("[data-add]").forEach(btn=>btn.onclick=()=>{
  items.set(btn,(items.get(btn)||0)+1);updateCart();
  document.querySelector("#result").scrollIntoView({block:"nearest"});
});`,
 zuri: `
const rooms=document.querySelector("#rooms"),result=document.querySelector("#result");
rooms.oninput=()=>{result.textContent=""};
rooms.onsubmit=e=>{
  e.preventDefault();
  const nights=(rooms.elements.departure.valueAsNumber-rooms.elements.arrival.valueAsNumber)/86400000;
  result.textContent=nights>0?nights+" night(s) · Estimated room total TSh "+(nights*Number(rooms.elements.rate.value)).toLocaleString("en-TZ")+". No booking has been made.":"Check-out must be after check-in.";
};`,
 stockroom: 'const rows=document.querySelectorAll(".list article");document.querySelector("#filter").addEventListener("input",e=>rows.forEach(row=>{row.hidden=!row.firstElementChild.textContent.toLowerCase().includes(e.target.value.toLowerCase());}));document.querySelectorAll("[data-stock]").forEach(btn=>btn.addEventListener("click",()=>{const n=btn.parentElement.querySelector("[data-qty]");n.textContent=Number(n.textContent)+1;document.querySelector("#units").textContent=Array.from(document.querySelectorAll("[data-qty]")).reduce((a,b)=>a+Number(b.textContent),0);}));',
 flowdesk: 'document.querySelector("#stage").addEventListener("change",e=>document.querySelectorAll("[data-stage]").forEach(row=>{row.hidden=!!e.target.value&&row.dataset.stage!==e.target.value;}));',
 relay: 'document.querySelector("#run").addEventListener("click",()=>{document.querySelector("#result").textContent="Sample workflow completed. No messages or data were sent.";});',
 payline: 'document.querySelector("#checkout").addEventListener("submit",e=>{e.preventDefault();document.querySelector("#result").textContent=new FormData(e.target).get("method")+" selected. No money was charged.";});'
};
export function starterSource(id: StarterId) {
 if (id === "baraza") return barazaPage(true);
 const t = ENTRY_TEMPLATES.find(v=>v.id===id);
 if (!t) throw new Error("Unknown starter");
 const [surface, ink, accent]=colors[id];
 const store=id==="soko"||id==="zuri";
 const masthead=store?shopHero(id==="zuri",id==="zuri"?"Boutique stays in Zanzibar.":"Furniture for slower living."):
   id==="payline"?'<h1>Checkout</h1>':
   id==="relay"?'<h1>Workflow builder</h1>':
   id==="stockroom"?'<h1>Stock overview</h1><div class="metrics"><div>Units on hand<strong id="units">370</strong></div><div>Products<strong>3</strong></div></div>':
   '<h1>Deal overview</h1><div class="metrics"><div>Pipeline value<strong>TSh 4.8M</strong></div><div>Won<strong>TSh 2.1M</strong></div></div><div class="mix" aria-label="Deal values by stage"></div>';
 let content=body[id];
 if(id==="soko"||id==="flowdesk"){
   let index=0;
   content=content.replace(/<article[^>]*>/g,tag=>tag+(id==="soko"?furniture(index++):'<b>'+["TSh 2.1M","TSh 1.8M","TSh 900K"][index++]+'</b>'));
 }
 return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t.name}</title>
<style>
:root{font:16px/1.5 system-ui,sans-serif;color:${ink};background:${surface};--accent:${accent}}
*{box-sizing:border-box;min-width:0}[hidden]{display:none!important}body{margin:0}
header,main,footer{max-width:${store?1220:920}px;margin:auto;padding:0 clamp(16px,4vw,48px)}
header{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-block:20px}
header strong{letter-spacing:-.05em;font-size:23px}header span{font-size:12px;text-align:right}
header strong:before{content:"";display:inline-block;vertical-align:middle;background:var(--accent);height:17px;width:17px;border-radius:6px 0;transform:rotate(-15deg);margin-right:9px}
h1,h2{line-height:1.1;letter-spacing:-.04em;margin:0 0 20px}
h1{font-size:clamp(30px,5vw,48px);margin-top:24px}
section{padding:30px 0 8px}h2{font-size:22px}
.list{display:grid;gap:12px;margin:18px 0}
article,form,ol,.metrics div{background:white;border:1px solid #16203816;border-radius:16px;padding:clamp(15px,2.3vw,26px)}
article,form{display:flex;align-items:center;flex-wrap:wrap;gap:12px}
article span{flex:1 1 130px;font-weight:600}
label{display:grid;gap:6px;font-size:14px;font-weight:600;flex:1 1 138px}
form{align-items:end}
button,input,select{min-height:46px;font:inherit;font-size:16px;border:1px solid #b1bac4;border-radius:9px;padding:10px 13px;max-width:100%;background:#fff;color:#17202d}
button{background:var(--accent);border:none;color:white;cursor:pointer;font-size:14px;font-weight:650}
button:hover,.feature button:hover{filter:brightness(.87)}
:focus-visible{outline:3px solid #1774de;outline-offset:3px}
footer{font-size:13px;padding-block:24px;margin-top:28px;border-top:1px solid #17202d25}
#basket>div{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 0;border-bottom:1px solid #34221929}
#basket button{background:transparent;color:#75381d;border:1px solid #bc997b}
#result{font-weight:550;font-size:14px}
.metrics{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.metrics div{font-size:13px}.metrics strong{display:block;font-size:clamp(19px,3vw,30px);letter-spacing:-.04em}
.mix{height:10px;border-radius:10px;margin-top:20px;background:linear-gradient(90deg,#7157dd 43.75%,#fff 43.75% 44.3%,#ab95ff 44.3% 81.25%,white 81.25% 81.8%,#edb657 81.8%)}
[data-stage] b{order:1;font-size:14px}
[data-stage] strong{order:2;border-radius:18px;padding:6px 12px;font-size:13px;background:#f0eaff;color:#583bb2}
[data-stage=Won] strong{background:#ddf8ef;color:#006247}
[data-stage=New] strong{background:#fff1c5;color:#744406}
[data-template=stockroom] .metrics div{background:#103e42;color:#fff}
#units{color:#8af1cf}
[data-qty]{font-size:22px;font-variant-numeric:tabular-nums}
[data-template=relay] main{background:radial-gradient(#335da631 1px,transparent 1px) 0 0/15px 15px}
ol{padding:4px 22px;counter-reset:step;list-style:none}
li{padding:18px 0;display:flex;gap:12px;align-items:center}
li+li{border-top:1px solid #dfe7f1}
li:before{counter-increment:step;content:"0"counter(step);background:#e0edff;color:#194a8d;font-weight:650;padding:10px;border-radius:12px}
[data-template=payline] main{max-width:540px;background:white;border-radius:22px;padding:26px;box-shadow:0 20px 68px #0f314511}
[data-template=payline] h1{margin:0;font-size:25px}
[data-template=payline] section{padding-top:18px}
#checkout{padding:0;border:none;display:grid}
[data-template=payline] h2{color:#496674;font-size:16px;margin:0;border-top:1px dashed #b5c9d2;padding-top:19px}
[data-template=payline] h2+p{font-size:25px;font-weight:700;margin:10px 0 24px}
${store?shopStyles:""}
${store?`
header strong,h2{font:normal 29px Georgia,serif;letter-spacing:-.04em}
.list{grid-template-columns:repeat(auto-fit,minmax(min(100%,224px),1fr));gap:18px}
article{flex-direction:column;align-items:stretch;border-radius:6px}
article span{flex:auto;font:24px Georgia,serif}
article strong{font-size:14px}article svg{border-radius:4px}
[data-template=zuri] article{border-top:4px solid var(--accent)}
[data-template=soko] article{background:none;padding:0;border:none}
[data-template=soko] button{border-radius:3px}`:""}
@media(max-width:520px){form button{width:100%}article[data-stage] span{flex-basis:100%}[data-qty]{margin-left:auto}[data-stock]{width:100%}header strong{font-size:21px}header span{max-width:40%}}
</style></head><body data-template="${id}"><header><strong>${t.name}</strong><span>${store?t.kind:"Sample · "+t.kind}</span></header>
<main>${masthead}${content}</main><footer>${t.name} · Replace sample details before publishing.</footer>
<script>${store?'document.querySelector("#explore")?.addEventListener("click",()=>{const target=document.querySelector("#browse");target.focus({preventScroll:true});target.scrollIntoView({block:"start"});});':""}${behavior[id]}<\/script></body></html>`;
}
