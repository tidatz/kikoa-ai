import test from "node:test";
import assert from "node:assert/strict";
import {quoteTrial,trialDates} from "../src/lib/zuri-trial.mjs";
const {today,arrival,departure}=trialDates(new Date("2026-12-16T03:00:00Z"));
const g={room:"garden",arrival,departure};
test("quotes two nights and rejects invalid or backwards dates",()=>{
 assert.deepEqual(quoteTrial(g,[],today),{ok:true,nights:2,total:380000});
 for(const bad of [{...g,departure:arrival},{...g,arrival:"2026-02-30"},{...g,room:"__proto__"},{...g,arrival:"2026-12-15"}])assert.deepEqual(quoteTrial(bad,[],today),{ok:false,reason:"dates"});
});
test("only overlapping approved requests for the same room block a quote",()=>{
 const approved={...g,status:"approved"};
 assert.deepEqual(quoteTrial(g,[approved],today),{ok:false,reason:"unavailable"});
 assert.equal(quoteTrial({...g,room:"ocean"},[approved],today).ok,true);
 assert.equal(quoteTrial(g,[{...approved,status:"pending"}],today).ok,true);
 assert.equal(quoteTrial({...g,arrival:departure,departure:"2026-12-22"},[approved],today).ok,true);
});
