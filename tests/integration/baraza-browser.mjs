// Local only. Install playwright-core, esbuild, @supabase/supabase-js@2 and @electric-sql/pglite.
// CHROMIUM_PATH=/path/to/chromium node --test tests/integration/baraza-browser.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { build } from "esbuild";
import { PGlite } from "@electric-sql/pglite";
import { barazaFiles, barazaMigration } from "../../server/engine/baraza.ts";

// Real browser, client SDK and PostgreSQL policies. Auth, Realtime and PostgREST transports are simulated.
test("two members exchange messages and a third sees the community feed only", {timeout:60000}, async () => {
  const db=new PGlite();
  const ids=[1,2,3].map(n=>"00000000-0000-4000-8000-00000000000"+n);
  const sdk=await build({stdin:{contents:'export {createClient} from "@supabase/supabase-js"',resolveDir:process.cwd()},bundle:true,format:"esm",write:false});
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    await db.exec(`
      create role authenticated;
      create role anon;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as
        $$ select current_setting('test.uid')::uuid $$;
      grant usage on schema auth to authenticated;
      ${barazaMigration}
    `);
    for(const id of ids)await db.query("insert into auth.users values($1)",[id]);
    const files={...barazaFiles(),"kikoa.config.js":'export const SUPABASE_URL="https://db.test",SUPABASE_ANON_KEY="local-test";'};
    const errors=[],listeners=new Map();
    async function open(id,width) {
      const page=await browser.newPage({viewport:{width,height:760}});
      page.setDefaultTimeout(12000);
      await page.routeWebSocket("**/*",ws=>{
        // Member three exercises polling when the channel is unavailable.
        if(id===ids[2])return ws.close();
        ws.onMessage(message=>{
          const frame=JSON.parse(String(message));
          if(frame[3]!=="phx_join")return;
          const [join,ref,topic,,payload]=frame;
          const changes=payload.config.postgres_changes.map(x=>({...x,id:1}));
          ws.send(JSON.stringify([join,ref,topic,"phx_reply",{status:"ok",response:{postgres_changes:changes}}]));
          listeners.set(id,()=>ws.send(JSON.stringify([join,null,topic,"postgres_changes",{
            ids:[1],data:{schema:"public",table:"baraza_entries",type:"INSERT",columns:[],record:{body:"channel data must not render"},old_record:{}}
          }])));
        });
      });
      page.on("pageerror",e=>errors.push(e.message));
      await page.route("**/*",async route=>{
        const req=route.request(),url=new URL(req.url()),path=url.pathname.slice(1);
        const headers={"access-control-allow-origin":"*","access-control-allow-methods":"POST,GET,OPTIONS","access-control-allow-headers":"*"};
        if(req.method()==="OPTIONS")return route.fulfill({headers,status:204});
        if(url.hostname==="app.test"&&Object.hasOwn(files,path))return route.fulfill({headers,body:files[path],contentType:path.endsWith("html")?"text/html":"application/javascript"});
        if(url.hostname==="esm.sh")return route.fulfill({headers,body:sdk.outputFiles[0].text,contentType:"application/javascript"});
        if(url.hostname==="db.test"&&path==="auth/v1/token")return route.fulfill({headers,json:{user:{id},access_token:id,refresh_token:"local",token_type:"bearer",expires_in:3600}});
        if(url.hostname!=="db.test"||path!=="rest/v1/baraza_entries"||req.headers().authorization!=="Bearer "+id)return route.abort();
        const rows=await db.transaction(async tx=>{
          await tx.exec("set local role authenticated");
          await tx.query("select set_config('test.uid',$1,true)",[id]);
          if(req.method()==="POST"){
            const {sender,recipient,body}=req.postDataJSON();
            await tx.query("insert into baraza_entries(sender,recipient,body) values($1,$2,$3)",[sender,recipient,body]);
            return null;
          }
          const or=url.searchParams.get("or");
          if(!or)assert.equal(url.searchParams.get("recipient"),"is.null");
          const peer=or?.match(/recipient\.eq\.([\da-f-]{36})/)?.[1];
          return (await tx.query("select * from baraza_entries where "+(or?"((sender=$1 and recipient=$2) or (sender=$2 and recipient=$1))":"recipient is null")+" order by created_at desc",or?[id,peer]:[])).rows;
        });
        if(rows===null)for(const notify of listeners.values())notify();
        return rows?route.fulfill({headers,json:rows}):route.fulfill({headers,status:201,body:""});
      });
      await page.goto("https://app.test/index.html");
      await page.fill("input[type=email]","member@example.test");
      await page.fill("input[type=password]","demo-only");
      await page.click("#auth button:first-of-type");
      await page.waitForSelector("#room");
      return page;
    }
    const a=await open(ids[0],360),b=await open(ids[1],1280),c=await open(ids[2],390);
    async function send(page,body){
      await page.fill("textarea",body);
      await page.click("#send button");
      await page.getByText(body,{exact:true}).waitFor();
    }
    await send(a,"Habari jamii");
    await c.getByText("Habari jamii",{exact:true}).waitFor();
    for(const [page,peer] of [[a,ids[1]],[b,ids[0]],[c,ids[0]]]){
      await page.click("#dm");
      await page.fill("#peer",peer);
    }
    assert.equal(listeners.size,2);
    await send(a,"Siri yetu");
    await b.getByText("Siri yetu",{exact:true}).waitFor({timeout:3500});
    await send(b,"Nimepata");
    await a.getByText("Nimepata",{exact:true}).waitFor({timeout:3500});
    assert.equal(await c.locator("#list").innerText(),"Hakuna ujumbe bado.");
    await b.click("#feed");
    await b.getByText("Habari jamii",{exact:true}).waitFor();
    assert.doesNotMatch(await b.locator("#list").innerText(),/Siri yetu/);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();await db.close();}
});
