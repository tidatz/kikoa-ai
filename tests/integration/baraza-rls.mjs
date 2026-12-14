// Standalone Node 24 integration test. Install @electric-sql/pglite@0.6.3 in an isolated test workspace.
import { PGlite } from "@electric-sql/pglite";
import { barazaMigration, realtimeMigration } from "../../server/engine/baraza.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("Baraza enforces audience, sender identity, restricted writes and account deletion", async () => {
  const db = new PGlite();
  const [a,b,c] = [1,2,3].map(n=>"00000000-0000-4000-8000-00000000000"+n);
  try {
    await db.exec(`
      create role authenticated;
      create role anon;
      create schema auth;
      create table auth.users(id uuid primary key);
      insert into auth.users values ('${a}'),('${b}'),('${c}');
      create function auth.uid() returns uuid language sql stable as
        $$ select current_setting('test.uid')::uuid $$;
      grant usage on schema auth to authenticated;
      ${barazaMigration}
      ${realtimeMigration}
      create publication supabase_realtime;
      ${realtimeMigration}
      ${realtimeMigration}
      set role authenticated;
    `);
    assert.equal((await db.query("select tablename from pg_publication_tables where pubname='supabase_realtime'")).rows[0].tablename,"baraza_entries");
    const login = id=>db.query("select set_config('test.uid',$1,false)",[id]);
    const send = (from,to,text)=>db.query("insert into baraza_entries(sender,recipient,body) values($1,$2,$3)",[from,to,text]);
    const read = async()=> (await db.query("select body from baraza_entries order by body")).rows.map(x=>x.body);
    await login(a);
    await send(a,null,"feed");
    await send(a,b,"private");
    await assert.rejects(send(b,a,"spoof"),{code:"42501"});
    await assert.rejects(send(a,a,"self"),{code:"23514"});
    await assert.rejects(send(a,b,"  "),{code:"23514"});
    await assert.rejects(send(a,b,"x".repeat(2001)),{code:"23514"});
    await login(b);
    assert.deepEqual(await read(),["feed","private"]);
    await send(b,a,"reply");
    await login(a);
    assert.deepEqual(await read(),["feed","private","reply"]);
    await login(c);
    assert.deepEqual(await read(),["feed"]);
    await assert.rejects(db.exec("update baraza_entries set recipient=null"),{code:"42501"});
    await assert.rejects(db.exec("delete from baraza_entries"),{code:"42501"});
    await db.exec("reset role; set role anon");
    await assert.rejects(read(),{code:"42501"});
    await db.exec("reset role");
    await db.query("delete from auth.users where id=$1",[b]);
    assert.deepEqual(await read(),["feed"]);
  } finally { await db.close(); }
});
