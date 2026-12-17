import test from "node:test";
import assert from "node:assert/strict";
import { domainHttpsReady, shouldAttachDomain, verifyDomainRecord, type DNSLookup } from "../server/infra/dns-verification.ts";

const apex={type:"A",name:"shop.co.tz",value:"75.2.60.5"};
const child={type:"CNAME",name:"www.shop.co.tz",value:"kikoa-ai.netlify.app"};
const txt={type:"TXT",name:"_kikoa-challenge.shop.co.tz",value:"kikoa-verify=Exact123"};
const lookup=(records:Record<string,string[]|false>):DNSLookup=>async(type,name)=>{
  const data=records[`${type} ${name}`];
  return {available:data!==false,values:Array.isArray(data)?data:[]};
};
test("Netlify apex DNS must not leave extra A or AAAA destinations",async()=>{
  const correct={"A shop.co.tz":["75.2.60.5"]};
  assert.equal((await verifyDomainRecord(apex,lookup(correct))).ok,true);
  assert.equal((await verifyDomainRecord(apex,lookup({"A shop.co.tz":["75.2.60.5","192.0.2.7"]}))).ok,false);
  assert.equal((await verifyDomainRecord(apex,lookup({...correct,"AAAA shop.co.tz":["2001:db8::a"]}))).ok,false);
  assert.equal((await verifyDomainRecord(apex,lookup({...correct,"AAAA shop.co.tz":false}))).indeterminate,true);
});
test("DNS ownership is exact while DNS target hostnames are case-insensitive",async()=>{
  assert.equal((await verifyDomainRecord(txt,lookup({"TXT _kikoa-challenge.shop.co.tz":[txt.value]}))).ok,true);
  assert.equal((await verifyDomainRecord(txt,lookup({"TXT _kikoa-challenge.shop.co.tz":[txt.value.toLowerCase()]}))).ok,false);
  assert.equal((await verifyDomainRecord(child,lookup({"CNAME www.shop.co.tz":["KIKOA-AI.NETLIFY.APP."]}))).ok,true);
  assert.equal((await verifyDomainRecord(child,lookup({"CNAME www.shop.co.tz":["kikoa-ai.netlify.app","otherwise.example"]}))).ok,false);
});
test("flattened entries must match both IPv4 and IPv6, not one lucky IP",async()=>{
  const values={"A kikoa-ai.netlify.app":["75.2.60.5"],"AAAA kikoa-ai.netlify.app":["2001:db8:0:0:0:0:0:1"],"A www.shop.co.tz":["75.2.60.5"],"AAAA www.shop.co.tz":["2001:db8::1"]};
  assert.equal((await verifyDomainRecord(child,lookup(values))).ok,true);
  assert.equal((await verifyDomainRecord(child,lookup({...values,"AAAA www.shop.co.tz":["2001:db8::2"]}))).ok,false);
  assert.equal((await verifyDomainRecord(child,lookup({...values,"AAAA kikoa-ai.netlify.app":false}))).indeterminate,true);
});
test("checking DNS is not approval to attach, and one successful TLS endpoint cannot mask other failures",()=>{
  const facts={confirmed:true,matchedHostname:true,ownership:true,routing:true,alreadyAttached:false};
  assert.equal(shouldAttachDomain(facts),true);
  for(const field of ["confirmed","matchedHostname","ownership","routing"] as const)assert.equal(shouldAttachDomain({...facts,[field]:false}),false);
  assert.equal(shouldAttachDomain({...facts,alreadyAttached:true}),false);
  assert.equal(domainHttpsReady([{status:"active"},{status:"pending"}]).status,"pending");
  assert.equal(domainHttpsReady([{status:"active"},{status:"active"}]).status,"active");
  assert.equal(domainHttpsReady([]).status,"pending");
});
