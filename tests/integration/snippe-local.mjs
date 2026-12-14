// Node 24, PGlite. No network access or payment initiation.
import {registerHooks} from "node:module";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {getTableConfig} from "drizzle-orm/pg-core";
import * as schema from "../../db/schema.ts";
import test from "node:test";
import assert from "node:assert/strict";

test("verified purchase, replay, renewal, expiry and Coin top-up",async()=>{
 const pg=new PGlite();
 const original=globalThis.fetch,oldKey=process.env.SNIPPE_API_KEY;
 const hooks=registerHooks({load(url,ctx,next){
   if(url.endsWith("/db/index.ts"))return {format:"module",shortCircuit:true,source:"export const db=globalThis.testDb"};
   if(url.endsWith("/server/infra/integrations.ts"))return {format:"module",shortCircuit:true,source:"export const platformSecret=async()=>null"};
   if(url.endsWith("/server/audit.ts"))return {format:"module",shortCircuit:true,source:"export const audit=async()=>{}"};
   return next(url,ctx);
 }});
 try {
  globalThis.testDb=drizzle({client:pg});
  for(const table of [schema.coinAccounts,schema.coinTransactions,schema.payments,schema.subscriptionPlans,schema.subscriptions]){
    const {name,columns}=getTableConfig(table);
    const fields=columns.map(c=>c.name+" "+c.getSQLType()+(c.name==="id"?" primary key default gen_random_uuid()":""));
    await pg.exec("create table "+name+" ("+fields.join(",")+")");
  }
  await pg.exec(`
   create unique index account_owner on coin_accounts(user_id);
   create unique index ledger_key on coin_transactions(idempotency_key);
   alter table coin_accounts alter balance set default 0,alter lifetime_granted set default 0;
   insert into subscription_plans(id,name,price_tzs,monthly_credits,grace_days) values('starter','Starter',15000,30,3);
  `);
  const one=async sql=>(await pg.query(sql)).rows[0];
  const order=async (purpose,method="checkout")=>(await pg.query("insert into payments(user_id,provider,status,method,purpose,plan_id,amount,currency,coin_quantity) values('owner','snippe','created',$1,$2,$3,$4,'TZS',$5) returning id",[method,purpose,purpose==="coin_topup"?null:"starter",purpose==="coin_topup"?5000:15000,purpose==="coin_topup"?5:null])).rows[0].id;
  process.env.SNIPPE_API_KEY="test-only";
  let data={reference:"first",currency:"TZS",amount:15000,status:"completed"};
  globalThis.fetch=async(url,opts)=>{
    assert.equal(opts.method,"GET");
    assert.ok(url.endsWith("/"+data.reference));
    return Response.json({data});
  };
  const {confirmPaymentWithProvider:confirm,addBillingMonth,processSubscriptionLifecycle}=await import("../../server/billing/subscriptions.ts");
  const id=await order("new");
  assert.equal((await confirm(id)).status,"created");
  for(const bad of [{amount:1000},{currency:"USD"},{allow_custom_amount:true}]){
    const saved=data;data={...data,...bad};await assert.rejects(confirm(id,"first"));data=saved;
  }
  assert.equal(await one("select * from coin_accounts"),undefined);
  data.metadata={kikoa_payment_id:id,plan:"starter"};
  const first=await confirm(id,"first");
  assert.ok(first.appliedAt);
  const end=(await one("select current_period_end from subscriptions")).current_period_end;
  await confirm(id,"first");
  assert.equal((await one("select balance from coin_accounts")).balance,30);
  const renewal=await order("renewal","mobile_money");
  data={reference:"second",status:"completed",metadata:{kikoa_payment_id:renewal},amount:{value:15000,currency:"TZS"}};
  await confirm(renewal,"second");
  assert.equal((await one("select current_period_end from subscriptions")).current_period_end.toISOString(),addBillingMonth(end).toISOString());
  const coins=await order("coin_topup");
  data={reference:"third",status:"completed",amount:5000,currency:"TZS"};
  assert.equal(await confirm(coins,"third"),undefined);
  data.metadata={kikoa_payment_id:coins,coin_quantity:"5",purchase_type:"coin_topup"};
  await confirm(coins,"third");
  await confirm(coins,"third");
  assert.equal((await one("select balance from coin_accounts")).balance,65);
  await pg.exec("update subscriptions set current_period_end=now()-interval '1 hour'");
  await processSubscriptionLifecycle();
  assert.equal((await one("select status from subscriptions")).status,"past_due");
  await pg.exec("update subscriptions set current_period_end=now()-interval '4 days'");
  await processSubscriptionLifecycle();
  assert.equal((await one("select status from subscriptions")).status,"expired");
 }finally{
  hooks.deregister();delete globalThis.testDb;globalThis.fetch=original;
  if(oldKey===undefined)delete process.env.SNIPPE_API_KEY;else process.env.SNIPPE_API_KEY=oldKey;
  await pg.close();
 }
});
