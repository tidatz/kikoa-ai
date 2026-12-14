import { templateHtml, TEMPLATE_CORE } from "./shared.ts";
import { paylineSql } from "./payline-sql.ts";
import { PAYLINE_HANDLER, PAYLINE_ENTRYPOINT, PAYLINE_CONFIG } from "./payline-edge.ts";

export const PAYLINE_MIGRATION = "supabase/migrations/0001_payline.sql";
export const PAYLINE_APP = String.raw`import {createTemplateApp,requestId,savedRequestId,clearRequestId} from './template-core.js';
import {SUPABASE_URL,SUPABASE_ANON_KEY} from './kikoa.config.js';
const $=id=>document.getElementById(id),money=value=>Number(value).toLocaleString('en-TZ')+' TZS';
let invoice=null,activeRequest=null,poll=null;
let token=new URLSearchParams(location.hash.slice(1)).get('invoice');
function cell(row,value){const td=document.createElement('td');td.textContent=String(value??'');row.append(td);return td;}
function clearIntent(action){clearRequestId(action);}
async function loadStaff(){
 const [invoices,attempts]=await Promise.all([app.list('payline_invoices?select=id,public_token,title,amount,status,created_at,paid_at&order=created_at.desc&limit=100'),app.list('payline_attempts?select=id,invoice_id,status,provider_ref,created_at&order=created_at.desc&limit=100')]);
 $('invoice-list').replaceChildren();for(const item of invoices){const row=document.createElement('tr');cell(row,item.title);cell(row,money(item.amount));cell(row,item.status);const actions=cell(row,'');
  const link=document.createElement('a'),url=new URL(location.href);url.hash=new URLSearchParams({invoice:item.public_token}).toString();url.search='';link.href=url.href;link.textContent='Open payment link';link.target='_blank';link.rel='noopener noreferrer';actions.append(link);
  if(item.status==='open'){const button=document.createElement('button');button.type='button';button.textContent='Void invoice';button.className='secondary';button.addEventListener('click',()=>app.run(async()=>{await app.rpc('payline_void_invoice',{p_id:item.id});await loadStaff();app.message('Invoice voided.');}));actions.append(document.createTextNode(' '),button);}
  $('invoice-list').append(row);
 }
 $('attempt-list').replaceChildren();for(const item of attempts){const row=document.createElement('tr');cell(row,item.id);cell(row,item.status);cell(row,item.provider_ref||'Awaiting provider');cell(row,new Date(item.created_at).toLocaleString());$('attempt-list').append(row);}
 $('invoice-empty').hidden=invoices.length>0;
}
async function checkStatus(){
 if(!token)return;invoice=await app.rpc('payline_get_invoice',{p_token:token},{public:true});
 if(!invoice){$('checkout-fields').disabled=true;app.message('This payment link is unavailable.',true);return;}
 $('invoice-title').textContent=invoice.title;$('invoice-amount').textContent=money(invoice.amount);$('invoice-state').textContent=invoice.status;
 if(invoice.status==='paid'){$('checkout-fields').disabled=true;$('payment-receipt').hidden=false;$('receipt-text').textContent='Payment verified · '+money(invoice.amount)+' · '+new Date(invoice.paid_at).toLocaleString();app.message('Payment verified. Keep this link as your receipt.');clearInterval(poll);return;}
 if(invoice.status==='void'){$('checkout-fields').disabled=true;app.message('This invoice has been voided.',true);clearInterval(poll);return;}
 if(activeRequest){const result=await app.rpc('payline_payment_status',{p_token:token,p_request_id:activeRequest},{public:true});
  if(result?.status==='failed'){$('retry-payment').hidden=false;app.message('The provider verified that this attempt failed. You can start a new attempt.',true);clearInterval(poll);}
  else if(result?.status==='initiating'){$('checkout-fields').disabled=false;app.message('Your payment attempt is saved, but its provider response is not confirmed. Re-enter the same details and submit to resume it safely.');}
  else if(result){$('checkout-fields').disabled=true;app.message('Payment pending. Complete the request on your phone, then refresh the status.');}
 }
}
const app=createTemplateApp({onReady:loadStaff,onLogout:()=>{$('invoice-list').replaceChildren();$('attempt-list').replaceChildren();},onPublicReady:async()=>{
 if(!token){$('public-checkout').hidden=true;return;}
 if(!/^[0-9a-f-]{36}$/i.test(token)){app.message('Invalid payment link.',true);return;}
 activeRequest=savedRequestId('payline:checkout');$('public-checkout').hidden=false;await checkStatus();
}});
addEventListener('hashchange',()=>{const next=new URLSearchParams(location.hash.slice(1)).get('invoice');if(next===token)return;token=next;activeRequest=savedRequestId('payline:checkout');clearInterval(poll);$('payment-form').reset();$('checkout-fields').disabled=false;$('payment-receipt').hidden=true;$('retry-payment').hidden=true;$('public-checkout').hidden=!token;if(token)app.ready.then(()=>checkStatus()).catch(error=>app.message(error.message,true));});
$('invoice-form').addEventListener('submit',event=>{event.preventDefault();app.run(async()=>{const payload={p_title:$('new-invoice-title').value.trim(),p_amount:Number($('new-invoice-amount').value)};const id=await requestId('payline:create-invoice',payload);const receipt=await app.rpc('payline_create_invoice',{p_id:id,...payload});if(receipt?.id!==id)throw new Error('Invoice receipt could not be verified. Retry safely.');$('invoice-form').reset();clearIntent('payline:create-invoice');await loadStaff();app.message('Invoice saved. Share its payment link with your customer.');});});
$('refresh-payline').addEventListener('click',()=>app.run(loadStaff));
$('payment-form').addEventListener('submit',event=>{event.preventDefault();app.run(async()=>{
 const digits=$('payer-phone').value.replace(/\D/g,'');const phone=digits.startsWith('255')?digits:digits.startsWith('0')?'255'+digits.slice(1):'255'+digits;
 const details={invoice_token:token,phone,first_name:$('payer-first').value.trim(),last_name:$('payer-last').value.trim(),email:$('payer-email').value.trim().toLowerCase()};
 if(!/^255[67]\d{8}$/.test(phone))throw new Error('Enter a Tanzanian mobile money number.');
 activeRequest=await requestId('payline:checkout',details);
 const response=await fetch(SUPABASE_URL+'/functions/v1/payline/checkout',{method:'POST',headers:{apikey:SUPABASE_ANON_KEY,'content-type':'application/json'},body:JSON.stringify({...details,request_id:activeRequest}),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(25000)});
 let result;try{result=await response.json();}catch{throw new Error('Receipt unavailable. Retry with the same details to check this payment safely.');}
 if(response.status===409&&result?.error?.includes('too old'))throw new Error('This uncertain payment is too old for automatic retry. Ask the merchant to reconcile it with the provider.');
 if(!response.ok||result?.request_id!==activeRequest||!['initiating','pending','completed','failed'].includes(result.status))throw new Error('Payment is not confirmed. Retry the same details or refresh the status.');
 $('checkout-fields').disabled=true;app.message('Payment request saved. Complete it on your phone. This page waits for provider verification.');await checkStatus();
 clearInterval(poll);let count=0;poll=setInterval(()=>{if(++count>36){clearInterval(poll);return;}checkStatus().catch(()=>{});},5000);
});});
$('refresh-payment').addEventListener('click',()=>app.run(async()=>{if(activeRequest){const response=await fetch(SUPABASE_URL+'/functions/v1/payline/status',{method:'POST',headers:{apikey:SUPABASE_ANON_KEY,'content-type':'application/json'},body:JSON.stringify({invoice_token:token,request_id:activeRequest}),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(25000)});const receipt=await response.json();if(!response.ok||receipt?.request_id!==activeRequest)throw new Error('Provider status could not be verified. Try refreshing again.');}await checkStatus();}));
$('retry-payment').addEventListener('click',()=>app.run(async()=>{if(!activeRequest)return;const state=await app.rpc('payline_payment_status',{p_token:token,p_request_id:activeRequest},{public:true});if(state?.status!=='failed')throw new Error('Only a provider-verified failed attempt can be retried as a new payment.');clearIntent('payline:checkout');activeRequest=null;$('retry-payment').hidden=true;$('checkout-fields').disabled=false;app.message('Ready for a new payment attempt.');}));
`;

export function paylineFiles(ownerEmail: string): Record<string, string> {
  return {
    "index.html": templateHtml({ id: "payline", title: "Payline", subtitle: "Invoices, mobile money requests and receipts verified by your payment provider.",
      publicContent: `<section id="public-checkout" hidden><h2 id="invoice-title">Payment link</h2><p id="invoice-amount"></p><p>Status: <strong id="invoice-state"></strong></p><form id="payment-form"><fieldset id="checkout-fields"><div class="grid"><label>First name<input id="payer-first" maxlength="80" autocomplete="given-name" required></label><label>Last name<input id="payer-last" maxlength="80" autocomplete="family-name" required></label><label>Email<input id="payer-email" type="email" maxlength="254" autocomplete="email" required></label><label>Mobile money number<input id="payer-phone" type="tel" maxlength="20" placeholder="0712 345 678" autocomplete="tel" required></label></div><p>Pay using your mobile money account. Approve the payment on your phone. A request is shown as paid only after the provider confirms it.</p><button type="submit">Request payment on my phone</button></fieldset></form><div class="row"><button id="refresh-payment" type="button" class="secondary">Refresh payment status</button><button id="retry-payment" type="button" hidden>Start a new attempt</button></div><div id="payment-receipt" hidden><h3>Receipt</h3><p id="receipt-text"></p></div></section>`,
      content: `<section><h2>Create an invoice</h2><form id="invoice-form"><div class="grid"><label>Description<input id="new-invoice-title" maxlength="160" required></label><label>Amount in TZS<input id="new-invoice-amount" type="number" min="500" max="100000000" step="1" required></label></div><button type="submit">Save invoice</button></form></section><section><div class="row"><h2>Invoices</h2><button id="refresh-payline" type="button" class="secondary">Refresh</button></div><p id="invoice-empty">No invoices yet. Create your first invoice above.</p><div class="table-wrap"><table><thead><tr><th>Description</th><th>Amount</th><th>Status</th><th>Payment link</th></tr></thead><tbody id="invoice-list"></tbody></table></div></section><section><h2>Payment attempts</h2><p>Pending requests are not receipts. Paid invoices require a server-side provider lookup. Signed webhooks update receipts; Refresh payment status can recover a missed notification.</p><div class="table-wrap"><table><thead><tr><th>Request</th><th>Status</th><th>Provider reference</th><th>Created</th></tr></thead><tbody id="attempt-list"></tbody></table></div></section>` }),
    "app.js": PAYLINE_APP, "template-core.js": TEMPLATE_CORE,
    [PAYLINE_MIGRATION]: paylineSql(ownerEmail),
    "supabase/functions/payline/index.ts": PAYLINE_ENTRYPOINT,
    "supabase/functions/payline/handler.ts": PAYLINE_HANDLER,
    "supabase/config.toml": PAYLINE_CONFIG,
  };
}
