import { useState, type FormEvent } from "react";
import type { EntryTemplate } from "../lib/entry-templates";

const inventory = [["Wireless Headphones","WH-100",342,"In stock"],["Desk Chair","DC-200",28,"Low stock"],["Laptop Stand","LS-300",0,"Out of stock"],["USB-C Hub","UC-400",95,"In stock"]] as const;
const deals = [["Website redesign","Acme Co.","24,000","Won"],["Mobile app","Brightlabs","18,000","In progress"],["Brand website","Soma","6,500","New"]] as const;
const furniture = [["The Amber Chair",690000],["Studio Side Table",240000],["Canvas Ottoman",310000]] as const;
export default function TemplateView({ template }: { template: EntryTemplate }) {
  const [filter, setFilter] = useState("");
  const [mode, setMode] = useState("");
  const [out, setOut] = useState("");
  const [bag, setBag] = useState<Record<string, number>>({});
  const [stock, setStock] = useState(inventory.map(r => ({ name:r[0], sku:r[1], qty:Number(r[2]) })));
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const find = (s: string) => s.toLowerCase().includes(filter.toLowerCase());
  const onDates = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (start >= end) { setOut("Check-out must be after check-in."); return; }
    setOut("Room options · Ocean Suite TZS 285,000/night · Garden Room TZS 190,000/night. No reservation has been made.");
  };
  if (template.id === "zuri") return <div className="k-example k-zuri">
    <div className="k-example-picture"><img src="/kikoa/zuri.webp" alt="Zuri Stays beachfront holiday website" /></div>
    <form className="k-example-controls" onSubmit={onDates}>
      <label>Check in<input type="date" required value={start} onChange={e => setStart(e.target.value)} /></label>
      <label>Check out<input type="date" required min={start || undefined} value={end} onChange={e => setEnd(e.target.value)} /></label>
      <label>Guests<select aria-label="Guests"><option>1 guest</option><option>2 guests</option><option>3 guests</option><option>4 guests</option></select></label>
      <button type="submit">Search rooms</button>
    </form><p role="status">{out}</p>
  </div>;
  if (template.id === "soko") return <div className="k-example k-soko">
    <div className="k-example-picture"><img src="/kikoa/soko.webp" alt="Soko Studio's modern furniture storefront" /></div>
    <div className="k-example-controls"><button type="button" onClick={() => setMode(mode ? "" : "cart")}>{mode ? "Back to collection" : `View cart (${Object.values(bag).reduce((a,b) => a+b,0)})`}</button></div>
    <ul>{furniture.filter(([n])=>!mode || bag[n]).map(([n,p])=><li key={n}><span><strong>{n}</strong><br />TZS {p.toLocaleString()}</span><button type="button" onClick={()=>setBag({...bag,[n]:mode ? Math.max(0,bag[n]-1) : (bag[n]??0)+1})}>{mode ? `Remove one · ${bag[n]}` : "Add to cart"}</button></li>)}</ul>
    {mode && <p role="status">Total TZS {furniture.reduce((s,[n,p])=>s+p*(bag[n]??0),0).toLocaleString()}</p>}
  </div>;
  if (template.id === "stockroom") return <div className="k-example k-stock">
    <h3>Inventory</h3><div className="k-example-controls"><label>Search items<input value={filter} onChange={e=>setFilter(e.target.value)} /></label></div>
    <ul>{stock.filter(r=>find(r.name+" "+r.sku)).map(r=><li key={r.sku}><span><strong>{r.name}</strong><br />{r.sku} · {r.qty} in stock</span><button type="button" onClick={()=>setStock(s=>s.map(x=>x.sku===r.sku?{...x,qty:x.qty+1}:x))}>+ 1 unit</button></li>)}</ul>
  </div>;
  if (template.id === "flowdesk") return <div className="k-example k-flow">
    <h3>Deals</h3><p>Total pipeline · $148,500</p><div className="k-example-controls"><label>Stage<select value={mode} onChange={e=>setMode(e.target.value)}><option value="">All stages</option><option>Won</option><option>In progress</option><option>New</option></select></label></div>
    <ul>{deals.filter(r=>!mode||r[3]===mode).map(r=><li key={r[0]}><span><strong>{r[0]}</strong><br />{r[1]}</span><span>${r[2]} · {r[3]}</span></li>)}</ul>
  </div>;
  if (template.id === "relay") return <div className="k-example k-flow">
    <h3>New order workflow</h3><ol><li>Trigger: Order created</li><li>Action: Add entry to spreadsheet</li><li>Action: Send confirmation</li></ol>
    <div className="k-example-controls"><button type="button" onClick={()=>setOut("Sample order processed in this preview. No messages or data were sent.")}>Run with sample order</button></div><p role="status">{out}</p>
  </div>;
  return <div className="k-example k-flow"><h3>Checkout</h3><p>Order #1024 · TZS 45,000</p>
    <div className="k-example-controls"><label>Payment method<select value={mode} onChange={e=>{setMode(e.target.value);setOut("");}}><option value="">Select method</option><option>Mobile money</option><option>Card</option></select></label>
    <button type="button" disabled={!mode} onClick={()=>setOut(`${mode} selected. This template does not collect payment information or money.`)}>Review payment</button></div><p role="status">{out}</p>
  </div>;
}
