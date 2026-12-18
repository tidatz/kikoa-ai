import { test } from "node:test";
import assert from "node:assert/strict";
import { assessPlannedProfile } from "../server/engine/registry.ts";
import { readRequirements, readArchitecture, structuredPlanStage } from "../server/engine/planner-output.ts";

const minimalRequirements = {
  summary: "Booking",
  pages: [{ name: "Booking", path: "index.html" }],
  auth: { required: true },
  data: { persistenceRequired: true },
  acceptanceCriteria: ["Staff reviews a persisted request."],
  unrelatedMetadata: { retained: true },
};
const minimalArchitecture = {
  techProfile: "static-supabase",
  tasks: [{ title: "Booking page", files: ["index.html"] }],
};
const j = JSON.stringify;

test("compatible minimal outputs retain extra metadata and accept complete JSON fences", () => {
  assert.deepEqual(readRequirements("```json\n"+j(minimalRequirements)+"\n```"), minimalRequirements);
  assert.deepEqual(readArchitecture(j(minimalArchitecture), 3), minimalArchitecture);
});

test("requirements cannot substitute strings for backend flags or arrays", () => {
  for (const [key, value] of [
    ["auth", { required: "true" }], ["data", { persistenceRequired: "true" }],
    ["payments", { required: "true" }], ["pages", { name: "Booking", path: "index.html" }],
    ["acceptanceCriteria", [null]], ["clarifications", "login method"], ["clarifications", [{ question: "Who can view records?" }]],
  ]) assert.throws(() => readRequirements(j({ ...minimalRequirements, [key as string]: value })), /check required fields/);
  assert.throws(() => readRequirements(j([minimalRequirements])), /check required fields/);
  assert.throws(() => readRequirements("Here is the plan: "+j(minimalRequirements)), /valid JSON object/);
  assert.throws(() => readRequirements("{}"), /check required fields/);
});

test("architecture must have a profile and executable tasks with specific usable paths", () => {
  for (const [key, value] of [
    ["techProfile", ""], ["tasks", []], ["tasks", [null]], ["tasks", [{ title: "   ", files: ["index.html"] }]],
    ["tasks", [{ title: "Login", files: ["../private"] }]], ["tasks", [{ title: "Login", files: "index.html" }]],
    ["tasks", [{ title: "Login", role: "invented", files: ["index.html"] }]], ["database", { required: "true" }],
    ["backend", { api: {} }],
  ]) assert.throws(() => readArchitecture(j({ ...minimalArchitecture, [key as string]: value }), 3), /check required fields/);
  const grouped=readArchitecture(j({...minimalArchitecture,tasks:[...minimalArchitecture.tasks,{title:"Booking script",files:["booking.js"]}]}),1);
  assert.deepEqual(grouped.tasks[0].files, ["index.html", "booking.js"]);
});

test("validated backend requirements never turn into an executable static plan", () => {
  const planned = readArchitecture(j({ ...minimalArchitecture, techProfile: "static-web" }), 3);
  assert.match(assessPlannedProfile([{id:"static-web",usable:true}], planned.techProfile,
    readRequirements(j(minimalRequirements)), planned).reason ?? "", /needs a backend/);
});

test("repair attempts are bounded; persistent malformed output reports that no build started", async () => {
  const requests: Array<string | undefined> = [];
  let events = 0;
  assert.deepEqual(await structuredPlanStage("requirements", async reason => {
    requests.push(reason); return { text: reason ? j(minimalRequirements) : "{" };
  }, readRequirements, async () => { events++; }), minimalRequirements);
  assert.deepEqual(requests, [undefined, "response must be one valid JSON object"]);
  assert.equal(events, 1);
  let calls=0;
  await assert.rejects(structuredPlanStage("architecture", async () => { calls++; return { text:"{}" }; },
    raw => readArchitecture(raw,3), async () => {}), /valid architecture plan.*No build was started/);
  assert.equal(calls,2);
});

test("output-limit retries once; provider errors aren't reissued", async () => {
  let calls=0;
  assert.deepEqual(await structuredPlanStage("architecture", async () => {
    if (++calls === 1) throw Error("output hit the token limit");
    return { text:j(minimalArchitecture) };
  }, raw=>readArchitecture(raw,3), async () => {}), minimalArchitecture);
  assert.equal(calls,2);
  const providerError=Error("provider unavailable");
  await assert.rejects(structuredPlanStage("architecture", async () => { throw providerError; },
    readRequirements, async () => { assert.fail("No provider retry expected"); }), e => e === providerError);
});

test("multiple decisions keep choices, reject impossible choices, and strip fabricated answers", () => {
  const clarifications = [
    {question:"Who may review requests?",why:"This determines record access.",options:["Assigned staff","Team leads"],defaultAssumption:"Assigned staff",answer:"Team leads"},
    {question:"Which language?",why:"This determines interface copy.",options:["Kiswahili","English"],defaultAssumption:"Kiswahili",answer:"English"},
  ];
  const result = readRequirements(j({...minimalRequirements,clarifications}));
  assert.equal(result.clarifications?.length,2);
  assert.deepEqual(result.clarifications?.[0].options,["Assigned staff","Team leads"]);
  assert.equal(Object.hasOwn(result.clarifications![0],"answer"),false);
  for (const invalid of [
    [...clarifications,clarifications[0]],
    [{...clarifications[0],options:["Assigned staff","assigned staff"]}],
    [{...clarifications[0],options:["Team leads","Guests"]}],
  ]) assert.throws(()=>readRequirements(j({...minimalRequirements,clarifications:invalid})),/clarifications/);
});

test("backend architecture binds UI, executable operation, data and permissions before generating", ()=>{
  const sql="supabase/migrations/0001_bookings.sql";
  const contract={
    action:"Save booking",page:"index.html",table:"bookings",access:"Guests submit; reception can read",
    operation:{kind:"rpc",name:"create_booking",source:sql,input:"Dates",success:"Booking reference"},
    verification:"Reload reception and find the request.",
  };
  const candidate={
    techProfile:"static-supabase",authStrategy:"Supabase Auth for reception",
    database:{required:true,tables:[{name:"bookings",columns:["id uuid"],policies:["staff read only"]}]},
    workflow:contract,
    tasks:[{title:"Create schema and function",files:[sql]},{title:"Wire booking UI",files:["index.html","booking.js"]}],
  };
  assert.equal(readArchitecture(j(candidate),1,true,true).workflow?.operation.name,"create_booking");
  assert.throws(()=>readArchitecture(j({...candidate,workflow:undefined}),3,true,true),/include workflow/);
  assert.throws(()=>readArchitecture(j({...candidate,workflow:{...contract,page:"unplanned.html"}}),3,true,true),/planned HTML page/);
  assert.throws(()=>readArchitecture(j({...candidate,workflow:{...contract,operation:{...contract.operation,source:"router.js"}}}),3,true,true),/planned RPC migration/);
  assert.throws(()=>readArchitecture(j({...candidate,authStrategy:"No login"}),3,true,true),/Supabase Auth strategy/);
  assert.throws(()=>readArchitecture(j({...candidate,database:{required:true,tables:[{name:"bookings",columns:["id"]}]}}),3,true,true),/access policies/);
  const edge={...contract,operation:{...contract.operation,kind:"edge",name:"booking-create",source:"supabase/functions/booking-create/index.ts"}};
  assert.throws(()=>readArchitecture(j({...candidate,workflow:edge,tasks:[...candidate.tasks,{title:"Wire edge",files:[edge.operation.source]}]}),3,true,true),/separately verified runtime/);
  const backend = (name: string) => ({api:[{name,kind:"rpc"}]});
  assert.throws(()=>readArchitecture(j({...candidate,backend:backend("a_different_rpc")}),3,true,true),/same RPC name/);
  assert.equal(readArchitecture(j({...candidate,backend:backend("create_booking")}),3,true,true).workflow?.operation.name,"create_booking");
});
