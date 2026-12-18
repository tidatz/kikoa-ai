import test from "node:test";
import assert from "node:assert/strict";
import { resolveMode, type Mode } from "../src/lib/message-mode.ts";

const cases: [string, Mode, Mode?][] = [
  ["Ongeza login na database, usichapishe production", "edit"],
  ["Ongeza login na database, usichapishe production", "edit", "edit"],
  ["Ongeza login, lakini usifanye deploy", "edit"],
  ["Usichapishe production. Ongeza login", "edit"],
  ["Build a booking form without publishing", "edit"],
  ["Add logins, but don't publish or deploy to production", "edit"],
  ["Add a dashboard; no deployment", "edit"],
  ["Do not deploy. Add login", "edit"],
  ["Usichapishe production", "ask"],
  ["Usichapishe production", "ask", "edit"],
  ["Do not deploy booking", "ask"],
  ["Do not publish", "ask", "edit"],
  ["Nahitaji mfumo wa booking uhifadhi wateja", "edit"],
  ["Tafadhali nahitaji tovuti ya hoteli", "edit"],
  ["I need a booking system that stores customers", "edit"],
  ["Nahitaji kujua jinsi ya kuhifadhi wateja", "ask"],
  ["I need to understand how to save customer records", "ask"],
  ["Ongeza login, lakini usibadilishe code", "ask"],
  ["Rekebisha fomu bila kuhariri code", "ask", "edit"],
  ["Do not edit code. Add login", "ask"],
  ["Add login, but don't make any changes", "ask", "edit"],
  ["Explain only, keep code unchanged", "ask"],
  ["Ongeza login bila kuchapisha wala kubadilisha code, usiguse files", "ask"],
  ["Andaa mpango wa booking, usichapishe", "plan"],
  ["How do I add login without deploying?", "ask"],
  ["Nahitaji mfumo wa booking uhifadhi wateja", "ask", "ask"],
  ["Ongeza login na database, usichapishe production", "plan", "plan"],
];
for (const [message, expected, requested] of cases) test(`routes ${requested ?? "auto"}: ${message}`, () => {
  assert.equal(resolveMode(message, requested), expected);
});

import { workspaceAction } from "../src/lib/message-mode.ts";
import { systemIntent } from "../src/lib/system-intent.ts";
test("routes actual operational requests to an upgrade, not advice or a file-only patch", ()=>{
  for(const text of [
    "Nahitaji mfumo wa booking uhifadhi wateja",
    "Naomba unganisha database ya Zuri Stays?",
    "Unaweza kuunganisha database ya Zuri Stays?",
    "Unganisha database, usichapishe production",
    "I want a booking system, not a landing page",
    "Add login to the reception workspace",
    "Can you connect a database to Zuri Stays?",
    "Tengeneza full-stack app ya bookings",
  ]) assert.equal(workspaceAction(text,"auto","static-web"),"system-plan",text);
});
test("capability questions, visual work and explicit read-only never upgrade a project",()=>{
  assert.equal(workspaceAction("Elezea uwezo wa KIKOA kutengeneza full stack","auto","static-web"),"ask");
  assert.equal(workspaceAction("Je KIKOA inaweza kuunganisha database?","auto","static-web"),"ask");
  assert.equal(workspaceAction("Kuunganisha database, usiguse faili","auto","static-web"),"ask");
  assert.equal(workspaceAction("Ongeza database","ask","static-web"),"ask");
  assert.equal(workspaceAction("Ongeza database","plan","static-web"),"plan");
  assert.equal(workspaceAction("Ongeza database","auto","static-supabase"),"edit");
  assert.equal(workspaceAction("Change the login button color","auto","static-web"),"edit");
  assert.equal(workspaceAction("Build a booking form with a WhatsApp link","auto","static-web"),"edit");
  assert.equal(workspaceAction("Jenga landing page, bila database","auto","static-web"),"edit");
  assert.deepEqual(systemIntent("Build a visual mockup of a booking system"),{records:false,accounts:false});
});
