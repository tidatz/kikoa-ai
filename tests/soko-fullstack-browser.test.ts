import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { templateBrowserFixture } from "./soko-browser-fixture.ts";
import { sokoFiles, SOKO_MIGRATION } from "../server/engine/templates/soko-template.ts";
import { relayFiles, RELAY_MIGRATION } from "../server/engine/templates/relay-template.ts";
import { flowdeskFiles } from "../server/engine/templates/flowdesk-template.ts";
import { stockroomFiles } from "../server/engine/templates/stockroom-template.ts";

const enabled=!!process.env.ZURI_TEST_DATABASE_URL,owner="owner@example.invalid";
const options={skip:!enabled,timeout:90_000};

test("Soko mobile browser and real SQL order flow under public sandbox CSP",options,async t=>{
  const f=await templateBrowserFixture(sokoFiles(owner),SOKO_MIGRATION);t.after(f.close);
  const product=randomUUID();
  await f.db.query("select public.soko_save_product($1,'Browser chair','<img onerror=alert(1)>',12000,true)",[product]);
  async function orderStatus(pattern:RegExp){await f.page.waitForFunction(({source,flags}:any)=>new RegExp(source,flags).test(document.getElementById("soko-order-status")?.textContent??""),{source:pattern.source,flags:pattern.flags});}
  async function customer(){await f.page.locator('#soko-checkout [name="name"]').fill("Browser Guest");await f.page.locator('#soko-checkout [name="email"]').fill("Browser@Example.invalid");}

  await t.test("unconfigured database disables the app; no fake catalogue or backend call",async()=>{
    await f.open(true);assert.equal(await f.page.locator("#staff-email").isDisabled(),true);assert.equal(f.requests.length,0);
  });
  await t.test("public catalogue, cart and rapid double submit produce one private server-priced request",async()=>{
    await f.open();await f.page.locator("#soko-catalog button").waitFor();assert.equal(await f.page.evaluate(()=>globalThis.origin),"null");
    assert.equal(await f.page.locator("#soko-catalog img").count(),0,"Untrusted product text must not become HTML");
    await f.page.locator("#soko-catalog button").click();await f.page.locator("#soko-catalog button").click();await customer();
    await f.page.locator("#soko-checkout").evaluate((form:HTMLFormElement)=>{form.requestSubmit();form.requestSubmit();});await orderStatus(/Order request received/);
    const requests=f.requests.filter(r=>r.name==="soko_request_order");assert.equal(requests.length,1);assert.equal(requests[0].origin,"null");assert.equal(requests[0].role,"anon");
    const row=(await f.db.query("select * from public.soko_order_requests where request_id=$1",[requests[0].args.p_request_id])).rows[0];
    assert.equal(row.total_tzs,"24000");assert.equal(row.status,"pending");assert.equal(row.email,"browser@example.invalid");
    assert.match(await f.page.locator("#soko-order-status").textContent(),/No money was charged/);assert.equal(await f.page.locator("#soko-checkout button[type=submit]").isDisabled(),true);
    assert.doesNotMatch(new URL(f.page.url()).hash,/Browser|example\.invalid/i);
  });
  await t.test("lost receipt, archived product and page reload preserve cart and original order identity",async()=>{
    await f.open();await f.page.locator("#soko-catalog button").waitFor();await f.page.locator("#soko-catalog button").click();await customer();f.dropNext("soko_request_order");
    await f.page.locator("#soko-checkout button[type=submit]").click();await orderStatus(/Could not confirm/);
    const first=f.requests.filter(r=>r.name==="soko_request_order").at(-1)!;
    await f.db.query("select public.soko_save_product($1,'Browser chair','Archived after submission',99000,false)",[product]);
    await f.page.reload();await f.page.locator("#soko-cart input").waitFor();await customer();
    await f.page.locator("#soko-checkout button[type=submit]").click();await orderStatus(/Order request received/);
    const last=f.requests.filter(r=>r.name==="soko_request_order").at(-1)!;assert.equal(last.args.p_request_id,first.args.p_request_id);
    assert.equal((await f.db.query("select count(*)::int n from public.soko_order_requests where request_id=$1",[first.args.p_request_id])).rows[0].n,1);
    assert.match(await f.page.locator("#soko-order-status").textContent(),/12,000/);
  });
  await t.test("an unrelated staff product save cannot overwrite an uncertain guest order reference",async()=>{
    await f.db.query("select public.soko_save_product($1,'Browser chair','Available again',12000,true)",[product]);
    await f.open();await f.page.locator("#soko-catalog button").waitFor();await f.page.locator("#soko-catalog button").click();await customer();f.dropNext("soko_request_order");
    await f.page.locator("#soko-checkout button[type=submit]").click();await orderStatus(/Could not confirm/);
    const first=f.requests.filter(r=>r.name==="soko_request_order").at(-1)!.args.p_request_id;
    const retryFragment=new URL(f.page.url()).hash;await f.page.locator("#staff-access").click();
    assert.equal(new URL(f.page.url()).hash,retryFragment,"Opening staff access must preserve the entire retry and cart fragment");
    await f.login();await f.page.locator('#soko-product-form [name="name"]').fill("Unrelated catalogue edit");await f.page.locator('#soko-product-form [name="price"]').fill("1000");await f.page.locator("#soko-product-form button[type=submit]").click();await f.status(/Product saved/);
    const fragment=new URLSearchParams(new URL(f.page.url()).hash.slice(1));assert.equal(fragment.get("kikoa_request:soko-order"),first);assert.notEqual(fragment.get("kikoa_request:soko-product"),first);
    await f.page.reload();await f.page.locator("#soko-cart input").waitFor();await customer();await f.page.locator("#soko-checkout button[type=submit]").click();await orderStatus(/Order request received/);
    assert.equal(f.requests.filter(r=>r.name==="soko_request_order").at(-1)!.args.p_request_id,first);assert.equal((await f.db.query("select count(*)::int n from public.soko_order_requests where request_id=$1",[first])).rows[0].n,1);
  });
  await t.test("staff sign-in loads private orders and saves a real product; logout clears private UI",async()=>{
    await f.login();await f.page.locator("#soko-orders article").first().waitFor();assert.match(await f.page.locator("#soko-orders").textContent(),/browser@example.invalid/);
    await f.page.locator('#soko-product-form [name="name"]').fill("Browser table");await f.page.locator('#soko-product-form [name="description"]').fill("Added through the staff form");await f.page.locator('#soko-product-form [name="price"]').fill("25000");
    await f.page.locator("#soko-product-form button[type=submit]").click();await f.status(/Product saved/);
    assert.equal((await f.db.query("select count(*)::int n from public.soko_products where name='Browser table' and price_tzs=25000")).rows[0].n,1);
    const previousId=await f.page.locator('#soko-product-form [name="id"]').inputValue();await f.page.locator("#soko-product-clear").click();assert.equal(await f.page.locator('#soko-product-form [name="id"]').inputValue(),"");
    await f.page.locator('#soko-product-form [name="name"]').fill("Browser stool");await f.page.locator('#soko-product-form [name="price"]').fill("9000");await f.page.locator("#soko-product-form button[type=submit]").click();await f.page.locator("#soko-products").getByText(/Browser stool/).waitFor();
    assert.notEqual(await f.page.locator('#soko-product-form [name="id"]').inputValue(),previousId);assert.equal((await f.db.query("select count(*)::int n from public.soko_products where name in ('Browser table','Browser stool')")).rows[0].n,2);
    await f.page.locator("#staff-logout").click();await f.status(/Signed out/);assert.equal(await f.page.locator("#staff-content").isHidden(),true);assert.equal(await f.page.locator("#soko-orders").textContent(),"");
  });
  assert.deepEqual(f.errors,[]);
});

test("Relay mobile browser saves and executes real workflows and due schedules",options,async t=>{
  const f=await templateBrowserFixture(relayFiles(owner),RELAY_MIGRATION);t.after(f.close);
  await f.open();
  await t.test("an ordinary confirmed account cannot open the staff workspace",async()=>{
    await f.login("visitor@example.invalid");assert.equal(await f.page.locator("#staff-content").isHidden(),true);assert.match(await f.page.locator("#template-status").textContent(),/no staff permission/);
  });
  await t.test("owner creates a workflow and a double click saves one real execution",async()=>{
    await f.login();await f.page.locator('#relay-editor [name="name"]').fill("Browser follow-up");await f.page.locator(".relay-text").first().fill("Call the buyer");
    await f.page.locator("#relay-add-step").click();await f.page.locator(".relay-kind").nth(1).selectOption("append_event");await f.page.locator(".relay-text").nth(1).fill("Follow-up prepared");
    await f.page.locator("#relay-editor button[type=submit]").click();await f.status(/Workflow saved/);
    const run=f.page.locator("#relay-workflows").getByRole("button",{name:"Run workflow",exact:true});await run.evaluate((button:HTMLButtonElement)=>{button.click();button.click();});await f.status(/Run completed/);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_runs")).rows[0].n,1);assert.equal((await f.db.query("select count(*)::int n from public.relay_tasks")).rows[0].n,1);assert.equal((await f.db.query("select count(*)::int n from public.relay_events")).rows[0].n,1);
    assert.equal(f.requests.filter(r=>r.name==="relay_run_workflow").length,1);assert.doesNotMatch(new URL(f.page.url()).hash,/Call|buyer|Follow-up/);
  });
  await t.test("lost execution receipt and reauthentication reveal the stored result without rerunning",async()=>{
    f.dropNext("relay_run_workflow");await f.page.locator("#relay-workflows").getByRole("button",{name:"Run again",exact:true}).click();await f.status(/invalid response|not completed/);
    const pending=f.requests.filter(r=>r.name==="relay_run_workflow").at(-1)!.args.p_run_id;
    await f.page.reload();await f.login();await f.page.locator("#relay-runs article").first().waitFor();
    assert.match(await f.page.locator("#relay-runs").textContent(),new RegExp(pending));assert.equal((await f.db.query("select count(*)::int n from public.relay_runs where run_id=$1",[pending])).rows[0].n,1);
    assert.equal(f.requests.filter(r=>r.name==="relay_run_workflow").length,2,"Reload must never execute a workflow automatically");
  });
  await t.test("saved due schedule executes on explicit command, and a real task can be completed",async()=>{
    const time=await f.page.evaluate(()=>{const d=new Date(Date.now()-3600000);d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,16);});
    await f.page.locator('#relay-schedule [name="next"]').fill(time);await f.page.locator("#relay-schedule button[type=submit]").click();await f.status(/Schedule saved/);
    await f.page.locator("#relay-run-due").click();await f.status(/1 due workflow\(s\) executed/);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_runs")).rows[0].n,3);
    await f.page.locator("#relay-tasks").getByRole("button",{name:"Mark done",exact:true}).first().click();await f.status(/Task updated/);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_tasks where status='done'")).rows[0].n,1);
    await f.page.locator("#relay-new").click();assert.equal(await f.page.locator('#relay-editor [name="id"]').inputValue(),"");await f.page.locator('#relay-editor [name="name"]').fill("Second browser workflow");await f.page.locator(".relay-text").fill("A separate task");await f.page.locator("#relay-editor button[type=submit]").click();await f.status(/Workflow saved/);
    assert.equal((await f.db.query("select count(*)::int n from public.relay_workflows")).rows[0].n,2);
    await f.page.locator("#staff-logout").click();await f.status(/Signed out/);assert.doesNotMatch(await f.page.locator("#relay-tasks").textContent(),/Call the buyer/);
  });
  assert.deepEqual(f.errors,[]);
});

test("Flowdesk mobile browser persists a contact, deal and pipeline change",options,async t=>{
  const f=await templateBrowserFixture(flowdeskFiles(owner),"supabase/migrations/0001_flowdesk.sql");t.after(f.close);await f.open();await f.login();
  await f.page.locator('#contact-form [name="full_name"]').fill("Browser contact");await f.page.locator('#contact-form [name="company"]').fill("Fixture company");await f.page.locator('#contact-form [name="email"]').fill("contact@example.invalid");
  await f.page.locator("#contact-form button[type=submit]").click();await f.status(/Contact saved/);
  const contact=(await f.db.query("select id from public.flowdesk_contacts where email='contact@example.invalid'")).rows[0].id;
  await f.page.locator('#deal-form [name="contact_id"]').selectOption(contact);await f.page.locator('#deal-form [name="title"]').fill("Browser deal");await f.page.locator('#deal-form [name="value_tzs"]').fill("150000");
  await f.page.locator("#deal-form button[type=submit]").click();await f.status(/Deal saved/);assert.match(await f.page.locator("#pipeline-value").textContent(),/150,000/);
  await f.page.locator("#deals").getByRole("button",{name:"Edit deal",exact:true}).click();await f.page.locator('#deal-form [name="stage"]').selectOption("won");await f.page.locator("#deal-form button[type=submit]").click();await f.status(/Deal saved/);
  await f.page.waitForFunction(()=>document.getElementById("won-count")?.textContent==="1");
  assert.equal((await f.db.query("select stage from public.flowdesk_deals where title='Browser deal'")).rows[0].stage,"won");assert.equal(await f.page.locator("#won-count").textContent(),"1");
  await f.page.locator("#staff-logout").click();await f.status(/Signed out/);assert.doesNotMatch(await f.page.locator("#contacts").textContent(),/Browser contact/);assert.deepEqual(f.errors,[]);
});

test("Stockroom mobile browser records stock once and refuses an oversell",options,async t=>{
  const f=await templateBrowserFixture(stockroomFiles(owner),"supabase/migrations/0001_stockroom.sql");t.after(f.close);await f.open();await f.login();
  await f.page.locator('#item-form [name="sku"]').fill("BR-1");await f.page.locator('#item-form [name="name"]').fill("Browser item");await f.page.locator('#item-form [name="reorder_level"]').fill("2");await f.page.locator('#item-form [name="unit_cost_tzs"]').fill("5000");
  await f.page.locator("#item-form button[type=submit]").click();await f.status(/Item saved/);
  const item=(await f.db.query("select id from public.stockroom_items where sku='BR-1'")).rows[0].id;
  await f.page.locator('#movement-form [name="item_id"]').selectOption(item);await f.page.locator('#movement-form [name="quantity"]').fill("5");await f.page.locator('#movement-form [name="reason"]').fill("Opening stock");
  await f.page.locator("#movement-form").evaluate((form:HTMLFormElement)=>{form.requestSubmit();form.requestSubmit();});await f.status(/Movement saved/);
  assert.equal((await f.db.query("select quantity::text from public.stockroom_items where id=$1",[item])).rows[0].quantity,"5");assert.equal((await f.db.query("select count(*)::int n from public.stockroom_movements")).rows[0].n,1);
  await f.page.locator("#another-movement").click();await f.page.locator('#movement-form [name="item_id"]').selectOption(item);await f.page.locator('#movement-form [name="direction"]').selectOption("out");await f.page.locator('#movement-form [name="quantity"]').fill("6");await f.page.locator('#movement-form [name="reason"]').fill("Sale attempt");
  await f.page.locator("#movement-form button[type=submit]").click();await f.status(/Not enough stock/);
  assert.equal((await f.db.query("select quantity::text from public.stockroom_items where id=$1",[item])).rows[0].quantity,"5");assert.equal((await f.db.query("select count(*)::int n from public.stockroom_movements")).rows[0].n,1);assert.deepEqual(f.errors,[]);
});
