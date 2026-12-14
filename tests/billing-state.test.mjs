import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesReservedCheckout as match} from '../server/billing/checkout-recovery.ts';
import {paymentFinal, paymentNeedsCheck, stopChecking, validPaymentId} from '../src/lib/payment-watch.ts';
const id="00000000-0000-4000-8000-000000000001";
test("stop before requesting an invalid payment",()=>{
  assert.ok(validPaymentId(id));
  for(const s of ["",id+"/", "null", id+"?plan=pro"]) assert.ok(!validPaymentId(s));
});
test("completion and activation are distinct",()=>{
  assert.ok(paymentNeedsCheck({status:"completed"}));
  assert.ok(paymentFinal({status:"completed",appliedAt:"2026-01-01"}));
  for(const status of ["failed","voided","expired"])assert.ok(paymentFinal({status}));
  for(const status of ["created","pending"])assert.ok(paymentNeedsCheck({status}));
});
test("status polling ends on repeated errors, elapsed deadline or attempt budget",()=>{
  assert.ok(!stopChecking(19,2,119999));
  for(const args of [[20,0,0],[3,3,0],[0,0,120000]]) assert.ok(stopChecking(...args));
});
const plan={id,purpose:"renewal",planId:"starter",coinQuantity:null};
const coins={id,purpose:"coin_topup",planId:null,coinQuantity:8};
const session={reference:"ref",metadata:{kikoa_payment_id:id,plan:"starter"}};
test("lost hosted subscription response can be matched to a reserved order",()=>{
  assert.ok(match(session,"ref",plan));
  assert.ok(!match(session,"different",plan));
  assert.ok(!match(session,"ref",{...plan,planId:"pro"}));
  assert.ok(!match(session,"ref",{...plan,id:"unknown"}));
});
test("coin and subscription orders are not interchangeable",()=>{
  const topup={reference:"ref",metadata:{kikoa_payment_id:id,purchase_type:"coin_topup",coin_quantity:"8"}};
  assert.ok(match(topup,"ref",coins));
  assert.ok(!match(topup,"ref",{...coins,coinQuantity:9}));
  assert.ok(!match(session,"ref",coins));
  assert.ok(!match(topup,"ref",plan));
});
