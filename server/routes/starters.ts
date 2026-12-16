import {workflows,workflowId} from "../../src/lib/workflows.ts";
import {recordsBlueprint} from "../engine/templates/records.ts";
import { Hono } from "hono";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { createHash } from "node:crypto";
import { projects, conversations, messages, projectSpecs } from "../../db/schema.ts";
import { ENTRY_TEMPLATES } from "../../src/lib/entry-templates.ts";
import { starterBlueprint } from "../engine/starter-blueprint.ts";
import { AppError, body, notFound, ok, payment } from "../http.ts";
import { asUser } from "../db.ts";
import { type AuthUser, userOf } from "../auth.ts";
import { rateLimit } from "../ratelimit.ts";
import { entitlements } from "../billing/entitlements.ts";
import { slugify } from "../access.ts";
import { randomToken } from "../crypto.ts";
import { createCheckpoint, writeFile } from "../engine/files.ts";

export function createStarterRoutes(transaction: typeof asUser = asUser) {
const routes = new Hono<{ Variables: { user: AuthUser } }>();
routes.post("/starters/:id/copy", rateLimit("starter-copy", 8, 60_000), async c => {
 const u=userOf(c);
 const entry=ENTRY_TEMPLATES.find(t=>t.id===c.req.param("id"));
 const flow=workflows.find(w=>workflowId(w)===c.req.param("id"));
 const template=entry??(flow?{id:workflowId(flow),name:flow[0],type:"dashboard",idea:"Track "+flow[0]+" records with "+flow.slice(1,6).join(", ")}:null);
 if (!template) throw notFound("Starter");
 const input=await body(c,z.object({ copyId:z.string().uuid() }));
 const id=createHash("sha256").update(JSON.stringify(["starter",u.id,template.id,input.copyId])).digest("hex")
   .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-a$4-$5");
 const result=await transaction(u.id,async tx=>{
   await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${u.id}, 0))`);
   const [existing]=await tx.select({ id:projects.id, techProfile:projects.techProfile }).from(projects).where(and(eq(projects.id,id),eq(projects.ownerId,u.id)));
   if (existing) {
     if (existing.techProfile !== "static-supabase") throw new AppError(409,"starter_legacy_copy","This copy request already created a visual-only project. Choose the system template again to create a new copy.");
     return { project:{id:existing.id}, alreadyCopied:true };
   }
   const ent=await entitlements(tx,u.id);
   if (!ent.features.includes("database")) throw payment("This system template requires a plan with database access. No project was created.", {reason:"database_required"});
   const limit=ent.plan.maxProjects;
   const rows=await tx.execute(sql`select count(*)::int n from projects where owner_id=${u.id}`);
   if (limit!=null && Number((rows.rows??rows)[0].n)>=limit) throw payment(`Your package allows ${limit} projects. Remove a project or choose a larger package.`);
   const starter = entry?starterBlueprint(entry,ent.features,u.email):recordsBlueprint(flow!,ent.features);
   const [project]=await tx.insert(projects).values({id,ownerId:u.id,name:template.name,slug:`${slugify(template.name)}-${randomToken(3)}`,
     description:template.idea,techProfile:starter.techProfile,settings:starter.settings,projectType:template.type,status:"ready_for_review"}).returning({id:projects.id});
   const [chat]=await tx.insert(conversations).values({projectId:id}).returning();
   await tx.insert(messages).values({conversationId:chat.id,projectId:id,role:"assistant",content:starter.message});
   await tx.insert(projectSpecs).values({projectId:id,version:1,brief:{idea:template.idea,entryTemplate:entry?.id??"records"},requirements:starter.requirements,architecture:starter.architecture});
   for (const [path, content] of Object.entries(starter.files)) await writeFile(tx,id,path,content);
   await createCheckpoint(tx,id,`Starter: ${template.name}`);
   return {project,alreadyCopied:false};
 });
 return ok(c,result,result.alreadyCopied?200:201);
});
return routes;
}

export const starterRoutes = createStarterRoutes();
