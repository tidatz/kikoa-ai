import { barazaPage } from "./baraza.ts";
import { ENTRY_TEMPLATES, type EntryTemplate } from "./entry-templates.ts";
export type StarterId = EntryTemplate["id"];

const hero: Record<Exclude<StarterId, "baraza">, string> = {
 soko: "Modern furniture that feels like home.",
 zuri: "Boutique stays in Zanzibar.",
 stockroom: "Stay on top of your stock.",
 flowdesk: "Move every deal forward.",
 relay: "Put repetitive work on autopilot.",
 payline: "A simpler checkout."
};
const colors: Record<Exclude<StarterId, "baraza">, [string,string,string]> = {
 soko:["#f5e9d5","#362a23","#a8542e"],zuri:["#e7f4ee","#132f2a","#107d73"],
 stockroom:["#ecf4f5","#163439","#11756e"],flowdesk:["#f1edfa","#221940","#6549ba"],
 relay:["#ecf2fc","#122842","#265eaa"],payline:["#eff5fa","#122f44","#17698a"]
};
const body: Record<Exclude<StarterId, "baraza">,string> = {
 soko: '<section aria-label="Collection"><h2>The collection</h2><div class="list"><article><span>Amber lounge chair</span><strong>TSh 690,000</strong><button data-add="690000">Add to cart</button></article><article><span>Canvas ottoman</span><strong>TSh 310,000</strong><button data-add="310000">Add to cart</button></article><article><span>Oak side table</span><strong>TSh 240,000</strong><button data-add="240000">Add to cart</button></article></div><p id="result" role="status">Your cart is empty.</p></section>',
 zuri: '<section><h2>Find your room</h2><form id="rooms"><label>Check-in<input name="arrival" type="date" required></label><label>Check-out<input name="departure" type="date" required></label><label>Guests<select><option>1 guest</option><option>2 guests</option><option>3 guests</option><option>4 guests</option></select></label><button>Search rooms</button></form><p id="result" role="status"></p><div class="list"><article><span>Garden Room</span><strong>TSh 190,000 / night</strong></article><article><span>Ocean Suite</span><strong>TSh 285,000 / night</strong></article></div></section>',
 stockroom: '<section><h2>Inventory</h2><label>Find an item<input id="filter" type="search" placeholder="Search by SKU or name"></label><div class="list"><article><span>WH-100 · Wireless Headphones</span><strong data-qty>342</strong><button data-stock>Add unit</button></article><article><span>DC-200 · Desk Chair</span><strong data-qty>28</strong><button data-stock>Add unit</button></article><article><span>LS-300 · Laptop Stand</span><strong data-qty>0</strong><button data-stock>Add unit</button></article></div></section>',
 flowdesk: '<section><h2>Sales pipeline</h2><label>Filter by stage<select id="stage"><option value="">All stages</option><option>Won</option><option>In progress</option><option>New</option></select></label><div class="list"><article data-stage="Won"><span>Website redesign</span><strong>Won</strong></article><article data-stage="In progress"><span>Mobile app</span><strong>In progress</strong></article><article data-stage="New"><span>Brand website</span><strong>New</strong></article></div></section>',
 relay: '<section><h2>New order workflow</h2><ol><li>Trigger: Order created</li><li>Action: Add entry to spreadsheet</li><li>Action: Queue confirmation</li></ol><button id="run">Run with sample order</button><p id="result" role="status"></p></section>',
 payline: '<section><h2>Order #1024</h2><p>Total · TSh 45,000</p><form id="checkout"><label>Payment method<select name="method" required><option value="">Choose a method</option><option>Mobile money</option><option>Card</option></select></label><button>Review payment</button></form><p id="result" role="status">This starter does not collect payment details or charge money.</p></section>'
};
const behavior: Record<Exclude<StarterId, "baraza">,string> = {
 soko: 'let total=0,count=0;document.querySelectorAll("[data-add]").forEach(btn=>btn.addEventListener("click",()=>{total+=Number(btn.dataset.add);count++;document.querySelector("#result").textContent=count+" item(s) in cart · TSh "+total.toLocaleString("en-TZ");}));',
 zuri: 'document.querySelector("#rooms").addEventListener("submit",e=>{e.preventDefault();const data=new FormData(e.target);document.querySelector("#result").textContent=data.get("arrival")<data.get("departure")?"Room options are shown below. No booking has been made.":"Check-out must be after check-in.";});',
 stockroom: 'const rows=document.querySelectorAll(".list article");document.querySelector("#filter").addEventListener("input",e=>rows.forEach(row=>{row.hidden=!row.firstElementChild.textContent.toLowerCase().includes(e.target.value.toLowerCase());}));document.querySelectorAll("[data-stock]").forEach(btn=>btn.addEventListener("click",()=>{const n=btn.parentElement.querySelector("[data-qty]");n.textContent=Number(n.textContent)+1;}));',
 flowdesk: 'document.querySelector("#stage").addEventListener("change",e=>document.querySelectorAll("[data-stage]").forEach(row=>{row.hidden=!!e.target.value&&row.dataset.stage!==e.target.value;}));',
 relay: 'document.querySelector("#run").addEventListener("click",()=>{document.querySelector("#result").textContent="Sample workflow completed. No messages or data were sent.";});',
 payline: 'document.querySelector("#checkout").addEventListener("submit",e=>{e.preventDefault();document.querySelector("#result").textContent=new FormData(e.target).get("method")+" selected. No money was charged.";});'
};
export function starterSource(id: StarterId) {
 if (id === "baraza") return barazaPage(true);
 const t = ENTRY_TEMPLATES.find(v=>v.id===id);
 if (!t) throw new Error("Unknown starter");
 const [surface, ink, accent]=colors[id];
 return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t.name}</title>
<style>
:root{font-family:system-ui,sans-serif;color:${ink};background:${surface};line-height:1.45}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0}header,main,footer{max-width:1050px;margin:auto;padding:17px 6%}
header{display:flex;justify-content:space-between;align-items:center;font-size:14px}header strong{font-size:18px}
.hero{min-height:210px;position:relative;isolation:isolate;overflow:hidden;display:grid;align-content:end;padding:24px;border-radius:20px;background:${ink};color:white}
.hero:after{content:"";z-index:-1;position:absolute;width:340px;height:340px;right:-55px;top:-155px;border-radius:50%;background:repeating-radial-gradient(circle at 45% 85%,${accent} 0,${accent} 23px,transparent 24px,transparent 37px);opacity:.85}
h1{max-width:570px;margin:0;font:700 clamp(27px,6vw,57px)/1.05 Georgia,serif;letter-spacing:-.03em}
section{padding:16px 0}h2{margin:0 0 13px}.list{display:grid;gap:8px;margin:14px 0}
article,form{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:12px;background:white;border-radius:11px}
form{justify-content:flex-start;align-items:end}label{display:grid;gap:5px;font-size:13px;font-weight:700}
button,input,select{font:inherit;font-size:14px;border:1px solid ${accent};border-radius:7px;padding:7px 10px;max-width:100%}
button{background:${accent};color:white;cursor:pointer}button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid ${ink};outline-offset:2px}
footer{border-top:1px solid color-mix(in srgb,${ink},transparent 75%);font-size:12px}
</style></head><body><header><strong>${t.name}</strong><span>${t.kind}</span></header>
<main><div class="hero"><h1>${hero[id]}</h1></div>${body[id]}</main><footer>${t.name} · Replace sample details before publishing.</footer>
<script>${behavior[id]}<\/script></body></html>`;
}
