import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";

test("Cloudflare planning and approval stay on exact records; proxy changes and batches are explicit", async()=>{
  const original=globalThis.fetch, zoneId="0123456789abcdef0123456789abcdef";
  const hooks=registerHooks({load(url,ctx,next){
    if(url.endsWith("/db/index.ts"))return {format:"module",shortCircuit:true,source:"export const db={}"};
    if(url.endsWith("/infra/integrations.ts")){
      const d=next(url,ctx);
      return {...d,source:String(d.source).replace(/export const userSecret = .*;/,"export const userSecret = async () => ({secret:{token:'synthetic-cloudflare-fixture'},config:{}});")};
    }
    return next(url,ctx);
  }});
  const requests=[], calls=[];
  const existing=new Map([["shop.co.tz",[
    {id:"keep-proxied",name:"shop.co.tz",type:"A",content:"75.2.60.5",proxied:true},
    {id:"unrelated",name:"unrelated.co.tz",type:"CNAME",content:"keep.example"},
  ]]]);
  let wrongZone=false, wrongResponse=false;
  try{
    globalThis.fetch=async(url,init={})=>{
      const u=new URL(url);
      assert.equal(u.origin,"https://api.cloudflare.com");
      assert.equal(init.redirect,"error");
      requests.push([u.pathname,init.method??"GET"]);
      if(u.pathname==="/client/v4/zones")return Response.json({success:true,result:[
        {id:zoneId,name:wrongZone?"different.co.tz":"shop.co.tz",status:"active"},
      ]});
      if(u.pathname.endsWith("/batch")){
        const data=JSON.parse(init.body);calls.push(data);
        return Response.json({success:true,result:{patches:data.patches.map(r=>({...r,content:wrongResponse?"wrong":r.content})),posts:data.posts.map(r=>({id:"new",...r}))}});
      }
      return Response.json({success:true,result:existing.get(u.searchParams.get("name"))??[]});
    };
    const {cloudflareZone,planCloudflareChanges,applyCloudflareChanges,requiredRecords}=await import("../../server/infra/dns.ts");
    const records=requiredRecords("shop.co.tz","fixture",{a:"75.2.60.5",cname:"kikoa-ai.netlify.app"});
    wrongZone=true;
    assert.equal(await cloudflareZone("owner","shop.co.tz"),null);
    wrongZone=false;
    assert.equal((await cloudflareZone("owner","shop.co.tz")).id,zoneId);
    const changes=await planCloudflareChanges("owner",zoneId,records);
    assert.deepEqual(changes.map(r=>r.action),["create","update"]);
    assert.equal(changes[1].beforeProxied,true);
    assert.equal(calls.length,0,"planning is not an apply");
    await applyCloudflareChanges("owner",zoneId,changes);
    assert.deepEqual(calls,[{posts:[{type:"TXT",name:"_kikoa-challenge.shop.co.tz",content:"kikoa-verify=fixture",ttl:3600}],
      patches:[{id:"keep-proxied",type:"A",name:"shop.co.tz",content:"75.2.60.5",ttl:3600,proxied:false}]}]);
    existing.get("shop.co.tz").push({id:"v6",name:"shop.co.tz",type:"AAAA",content:"2001:db8::9"});
    const conflict=await planCloudflareChanges("owner",zoneId,records);
    assert.equal(conflict[1].action,"conflict");
    await assert.rejects(applyCloudflareChanges("owner",zoneId,conflict),/no safe DNS/);
    assert.equal(calls.length,1);
    wrongResponse=true;
    await assert.rejects(applyCloudflareChanges("owner",zoneId,changes),/exact records/);
    assert.equal(requests.filter(([,m])=>m==="POST").length,2);
  }finally{hooks.deregister();globalThis.fetch=original;}
});
