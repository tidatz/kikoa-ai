import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {createRequire} from "node:module";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
// Run from repository root after npm ci --prefix tests/fixtures/zuri-tools.
// Override KIKOA_BROWSER_TOOLS_DIR to use a separate installation of those pinned tools.
const tools = createRequire(process.env.KIKOA_BROWSER_TOOLS_DIR
 ? resolve(process.env.KIKOA_BROWSER_TOOLS_DIR,"package.json")
 : new URL("../fixtures/zuri-tools/package.json",import.meta.url));
const {chromium}=tools("playwright");
const bin=(await import(pathToFileURL(tools.resolve("@sparticuz/chromium")).href)).default;
const server=await createServer({server:{host:'127.0.0.1',port:5193,strictPort:true},plugins:[{
 name:'synthetic-auth-only',enforce:'pre',transform(code,id){
  if(id.endsWith('/src/lib/auth.tsx'))return code.replace('await getUser().catch(() => null)','(sessionStorage.getItem("synthetic-signed-in") ? {id:"fixture"} : null)').replace('handleAuthCallback());','Promise.resolve(null));');
 }
}]});
await server.listen();
const u=server.resolvedUrls.local[0],origin=new URL(u).origin;
const b=await chromium.launch({executablePath:await bin.executablePath(),args:bin.args});
try{
 for(const mode of ['higher-quote','same-quote','copy-precedence']){
  const changed=mode!=='same-quote';
  let planPrice=1;
  const writes=[],errors=[];
  const c=await b.newContext({viewport:{width:390,height:844},locale:'en-US'});
  const p=await c.newPage();
  p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async r=>{
   const rq=r.request(),url=new URL(rq.url()),path=url.pathname;
   if(url.origin!==origin)return r.abort();
   if(!path.startsWith('/api/'))return r.continue();
   if(rq.method()!=='GET')writes.push([path,rq.postDataJSON()]);
   if(path==='/api/public/entry-pricing')return r.fulfill({json:{ok:true,data:{plan:planPrice,build:3}}});
   if(path==='/api/me')return r.fulfill({json:{ok:true,data:{user:{id:'fixture',role:'user',emailVerified:true},balance:10,features:[],plan:{}}}});
   if(path==='/api/starters/zuri/copy'&&rq.method()==='POST')return r.fulfill({json:{ok:true,data:{project:{id:'zuri-copy-only'}}}});
   if(path==='/api/projects'&&rq.method()==='POST')return r.fulfill({json:{ok:true,data:{project:{id:'fixture-project'}}}});
   return r.fulfill({json:{ok:true,data:[]}});
  });
  await p.goto(u+'build');
  const input=p.getByRole('textbox',{name:'Describe your website or app'});
  const prompt='Build a private equipment catalogue with an order dashboard.';
  await input.fill(prompt);
  if(changed){
   await p.locator('input[aria-label="Select files"]').setInputFiles({name:'synthetic.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic requirement only')});
   await p.getByRole('button',{name:'Remove synthetic.txt'}).waitFor();
  }
  await p.getByRole('button',{name:/Plan and build/}).click();
  await p.getByText(/Plan only · 1 AI Coins/).waitFor();
  await p.getByLabel('Send first prompt').click();
  await p.getByText('Create an account to build your project.').waitFor();
  const draft=await p.evaluate(()=>JSON.parse(localStorage.getItem('kikoa.entry.v1')));
  assert.equal(draft.idea,prompt);assert.ok(!draft.template);assert.equal(draft.planMaxCoins,1);
  assert.equal(draft.maxCoins,undefined);assert.deepEqual(writes,[]);
  if(changed)planPrice=2;
  if(mode==='copy-precedence'){
   await p.getByRole('button',{name:'Close',exact:true}).click();
   await p.getByRole('button',{name:/Zuri Stays/}).click();
   await p.getByRole('button',{name:'Use template',exact:true}).click();
   await p.waitForURL('**/login?next=*');
   const next=new URL(p.url()).searchParams.get('next');
   const copyId=new URL(next,origin).searchParams.get('copy');
   assert.ok(copyId);
   assert.deepEqual(writes,[]);
   await p.evaluate(()=>sessionStorage.setItem('synthetic-signed-in','1'));
   await p.goto(origin+next+'&resume=1');
   await p.waitForURL('**/app/projects/zuri-copy-only');
   assert.deepEqual(writes,[['/api/starters/zuri/copy',{copyId}]]);
   assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('kikoa.entry.v1'))),draft);
   await p.goto(origin+next);
   await p.getByRole('alert').filter({hasText:'Select the template again'}).waitFor();
   assert.equal(writes.length,1);
   await p.goto(u+'build');
   await input.waitFor();
   assert.equal(await input.inputValue(),prompt);
   assert.deepEqual(errors,[]);
   await c.close();
   console.log('PASS explicit Zuri copy: one copy, no uploads or AI plan, saved freeform prompt preserved');
   continue;
  }
  await p.evaluate(()=>sessionStorage.setItem('synthetic-signed-in','1'));
  await p.goto(u+'build?resume=1');
  if(changed){
   await p.getByText('The quote changed from 1 to 2 AI Coins. Send again to confirm.',{exact:true}).waitFor();
   assert.equal(await p.locator('textarea').first().inputValue(),prompt);
   await p.getByRole('button',{name:'Remove synthetic.txt'}).waitFor();
   assert.deepEqual(writes,[]);
   const paused=await p.evaluate(()=>JSON.parse(localStorage.getItem('kikoa.entry.v1')));
   assert.equal(paused.pending,false);assert.equal(paused.mode,'plan');
  }else{
   await p.waitForURL('**/app/projects/fixture-project');
   assert.equal(writes.length,1);
   assert.equal(writes[0][0],'/api/projects');
   assert.deepEqual({idea:writes[0][1].idea,template:writes[0][1].entryTemplate,cap:writes[0][1].entryPlanMaxCoins,build:writes[0][1].entryMaxCoins},
    {idea:prompt,template:undefined,cap:1,build:undefined});
   assert.equal(await p.evaluate(()=>localStorage.getItem('kikoa.entry.v1')),null);
  }
  await p.goto(u+'build?resume=1');await p.getByText(/AI Coins/).first().waitFor();
  assert.equal(writes.length,changed?0:1);
  assert.deepEqual(errors,[]);
  await c.close();
  console.log(changed?'PASS increased quote: zero uploads or project calls, even with saved attachment':'PASS unchanged quote: one exact freeform plan request and no repeat on reload');
 }
}finally{await b.close();await server.close();}
