/** Generated dependency-free Edge Function. Provider and database secrets never enter public artifacts. */
export const PAYLINE_HANDLER = String.raw`const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REF=/^[A-Za-z0-9_-]{1,160}$/;
const json=(status,value)=>new Response(status===204?null:JSON.stringify(value),{status,headers:{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-methods':'GET, POST, OPTIONS','access-control-allow-headers':'apikey, content-type'}});
const clean=(value,max)=>typeof value==='string'&&value.trim().length>0&&value.trim().length<=max?value.trim():null;
async function hash(value){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))).map(x=>x.toString(16).padStart(2,'0')).join('');}
export async function verifyWebhook(raw,timestamp,signature,secret,now=Date.now()){
 if(!/^\d{10}$/.test(timestamp||'')||!/^[a-f0-9]{64}$/i.test(signature||'')||Math.abs(Math.floor(now/1000)-Number(timestamp))>300||!secret)return false;
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const digest=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(timestamp+'.'+raw)));
 let difference=0;for(let i=0;i<digest.length;i++)difference|=digest[i]^parseInt(signature.slice(i*2,i*2+2),16);return difference===0;
}
export function createPaylineHandler(deps){
 const send=deps.fetch||fetch,now=deps.now||Date.now,env=deps.env;
 function config(){const url=env('SUPABASE_URL')||'',service=env('SUPABASE_SERVICE_ROLE_KEY')||'',provider=env('SNIPPE_API_KEY')||'',webhook=env('SNIPPE_WEBHOOK_SECRET')||'';
  if(!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)||!service||!provider||!webhook)throw new Error('configuration');return{url,service,provider,webhook,projectRef:new URL(url).hostname.split('.')[0]};}
 async function call(url,init){const response=await send(url,{...init,redirect:'error',signal:AbortSignal.timeout(7000)});let value;try{value=await response.json();}catch{throw new Error('upstream');}if(!response.ok)throw new Error('upstream');return value;}
 async function rpc(c,name,body={}){return call(c.url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:c.service,authorization:'Bearer '+c.service,'content-type':'application/json'},body:JSON.stringify(body)});}
 async function provider(c,path,body,key){const result=await call('https://api.snippe.sh'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+c.provider,'content-type':'application/json',...(key?{'Idempotency-Key':key}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!result?.data||typeof result.data!=='object'||Array.isArray(result.data))throw new Error('upstream');return result.data;}
 return async function handle(request){
  const url=new URL(request.url),route=url.pathname.replace(/^.*\/payline\/?/,'/');
  if(request.method==='OPTIONS')return json(204,null);
  try{
   if(route==='/health'&&request.method==='GET'){
    const c=config(),database=await rpc(c,'payline_health');const probe=url.searchParams.get('probe');
    if(database!==true||!UUID.test(probe||''))return json(503,{ok:false});
    return json(200,{ok:true,template:'payline',contractVersion:1,projectRef:c.projectRef,deploymentId:env('DENO_DEPLOYMENT_ID'),probe,checks:{database:true,providerConfigured:true,webhookConfigured:true}});
   }
   if(!['/checkout','/webhook','/status'].includes(route)||request.method!=='POST')return json(404,{error:'Not found'});
   if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return json(415,{error:'Use JSON'});
   if(Number(request.headers.get('content-length')||0)>16384)return json(413,{error:'Request too large'});
   const raw=await request.text();if(new TextEncoder().encode(raw).length>16384)return json(413,{error:'Request too large'});
   const c=config();
   if(route==='/webhook'){
    if(!await verifyWebhook(raw,request.headers.get('x-webhook-timestamp'),request.headers.get('x-webhook-signature'),c.webhook,now()))return json(401,{error:'Invalid webhook'});
    let event;try{event=JSON.parse(raw);}catch{return json(400,{error:'Invalid JSON'});}
    const type=event.type||event.event,data=event.data||event;
    if(!['payment.completed','payment.failed','payment.voided','payment.expired'].includes(type))return json(200,{received:true,ignored:true});
    if(!REF.test(data?.reference||''))return json(400,{error:'Invalid reference'});
    const requestId=UUID.test(data.metadata?.payline_attempt_id||'')?data.metadata.payline_attempt_id:null;
    const attempt=await rpc(c,'payline_webhook_attempt',{p_request_id:requestId,p_reference:data.reference});
    if(!attempt)return json(409,{error:'Payment not ready for reconciliation'});
    // A signed notification is a trigger to check the provider; it is never sufficient proof of payment.
    const actual=await provider(c,'/v1/payments/'+encodeURIComponent(data.reference));
    if(actual.reference!==data.reference||actual.amount?.value!==attempt.amount||actual.amount?.currency!==attempt.currency
      ||(actual.metadata?.payline_attempt_id!=null&&actual.metadata.payline_attempt_id!==attempt.id))return json(409,{error:'Payment verification mismatch'});
    const states={completed:'completed',pending:'pending',processing:'pending',failed:'failed',voided:'failed',expired:'failed'};
    const status=states[actual.status];if(!status)return json(409,{error:'Unrecognized payment state'});
    // A terminal webhook can precede the provider read model. Ask for redelivery instead of acknowledging stale pending data.
    if(status==='pending')return json(409,{error:'Provider confirmation is not available yet. Retry this webhook.'});
    // Bind the deduplication key to the verified outcome; a provider state that changes between retries is recorded separately.
    const eventId=await hash(String(event.id||data.reference)+':'+status+':'+await hash(raw));
    await rpc(c,'payline_reconcile',{p_request_id:attempt.id,p_reference:data.reference,p_event_id:eventId,p_status:status,p_amount:actual.amount.value,p_currency:actual.amount.currency});
    return json(200,{received:true});
   }
   let body;try{body=JSON.parse(raw);}catch{return json(400,{error:'Invalid JSON'});}
   if(route==='/status'){
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['invoice_token','request_id'].includes(k))
      ||!UUID.test(body.invoice_token||'')||!UUID.test(body.request_id||''))return json(400,{error:'Invalid status request'});
    const attempt=await rpc(c,'payline_lookup_attempt',{p_token:body.invoice_token,p_request_id:body.request_id});
    if(!attempt)return json(404,{error:'Payment not found'});
    if(!attempt.reference||attempt.status==='completed')return json(200,{request_id:attempt.id,status:attempt.status});
    const actual=await provider(c,'/v1/payments/'+encodeURIComponent(attempt.reference));
    if(actual.reference!==attempt.reference||actual.amount?.value!==attempt.amount||actual.amount?.currency!==attempt.currency
      ||(actual.metadata?.payline_attempt_id!=null&&actual.metadata.payline_attempt_id!==attempt.id))return json(409,{error:'Payment verification mismatch'});
    const status=({completed:'completed',pending:'pending',processing:'pending',failed:'failed',voided:'failed',expired:'failed'})[actual.status];
    if(!status)return json(409,{error:'Unrecognized payment state'});
    if(status==='pending')return json(200,{request_id:attempt.id,status:attempt.status});
    // Explicit customer refresh can recover a missed webhook. Only this server-side provider lookup changes the receipt.
    const receipt=await rpc(c,'payline_reconcile',{p_request_id:attempt.id,p_reference:attempt.reference,p_event_id:await hash('refresh:'+attempt.id+':'+status),p_status:status,p_amount:actual.amount.value,p_currency:actual.amount.currency});
    return json(200,receipt);
   }
   if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['invoice_token','request_id','phone','first_name','last_name','email'].includes(k)))return json(400,{error:'Invalid payment details'});
   const digits=typeof body.phone==='string'?body.phone.replace(/\D/g,''):'';const phone=digits.startsWith('255')?digits:digits.startsWith('0')?'255'+digits.slice(1):'255'+digits;
   const first=clean(body.first_name,80),last=clean(body.last_name,80),email=clean(body.email,254)?.toLowerCase();
   if(!UUID.test(body.invoice_token||'')||!UUID.test(body.request_id||'')||!/^255[67]\d{8}$/.test(phone)||!first||!last||!email||!/^\S+@\S+\.\S+$/.test(email))return json(400,{error:'Check the invoice and customer details'});
   const attempt=await rpc(c,'payline_begin_attempt',{p_token:body.invoice_token,p_request_id:body.request_id,p_phone:phone,p_first_name:first,p_last_name:last,p_email:email});
   if(attempt.id!==body.request_id||!Number.isSafeInteger(attempt.amount)||attempt.amount<500||attempt.currency!=='TZS')throw new Error('upstream');
   if(attempt.status!=='initiating'||attempt.provider_ref)return json(200,{request_id:attempt.id,status:attempt.status});
   // Snippe keys expire after 24h. Never recreate an uncertain payment outside a conservative 23h retry window.
   const created=Date.parse(attempt.created_at);if(!Number.isFinite(created)||now()-created>=23*60*60*1000)return json(409,{error:'This uncertain payment is too old for automatic retry. Ask the merchant to reconcile it with the provider.'});
   const payment=await provider(c,'/v1/payments',{payment_type:'mobile',details:{amount:attempt.amount,currency:'TZS'},phone_number:phone,
    customer:{firstname:first,lastname:last,email},webhook_url:c.url+'/functions/v1/payline/webhook',metadata:{payline_attempt_id:attempt.id}},'pl_'+(await hash(attempt.id)).slice(0,27));
   if(!REF.test(payment.reference||''))throw new Error('upstream');
   // Creation status can only be pending. Only independently verified server reconciliation can mark paid.
   const receipt=await rpc(c,'payline_record_provider',{p_request_id:attempt.id,p_reference:payment.reference});
   return json(200,receipt);
  }catch{return json(503,{error:'The payment service could not complete this request. Retry with the same details and reference; do not start a second payment.'});}
 };
}
`;

export const PAYLINE_ENTRYPOINT = `import { createPaylineHandler } from './handler.ts';
Deno.serve(createPaylineHandler({ env: (name) => Deno.env.get(name), fetch, now: Date.now }));
`;
export const PAYLINE_CONFIG = `[functions.payline]
verify_jwt = false
entrypoint = "./functions/payline/index.ts"
`;
