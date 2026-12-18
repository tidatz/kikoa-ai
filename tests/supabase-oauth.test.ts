import test from "node:test";
import assert from "node:assert/strict";
import { readScopedToken } from "../server/infra/supabase-oauth-policy.ts";

const ref="abcdefghijklmnopqrst", another="zyxwvutsrqponmlkjihg";
const valid={access_token:"local_test_access_token_never_real",refresh_token:"local_test_refresh_token_never_real",
  expires_in:3600,token_type:"Bearer",scope:"projects:read database:write secrets:read",project_refs:[ref]};
test("only an explicit, one-project management grant can be used",()=>{
  assert.equal(readScopedToken(valid).projectRef,ref);
  assert.throws(()=>readScopedToken({...valid,project_refs:null}),/exactly one/);
  assert.throws(()=>readScopedToken({...valid,project_refs:[ref,another]}),/exactly one/);
  assert.throws(()=>readScopedToken({...valid,project_refs:undefined}),/exactly one/);
  assert.throws(()=>readScopedToken(valid,another),/exactly one/);
});
test("refuses excessive, missing or malformed privileges and credentials",()=>{
  for(const scope of ["all","projects:read database:write","projects:read database:write secrets:read projects:write","projects:read database:write secrets:read secrets:write"])
    assert.throws(()=>readScopedToken({...valid,scope}),/supported development permissions/);
  for(const invalid of [{expires_in:1},{access_token:"x"},{refresh_token:" "},{token_type:"OAuth"}])
    assert.throws(()=>readScopedToken({...valid,...invalid}),/usable secure connection/);
});
