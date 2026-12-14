import { barazaFiles } from "../engine/baraza.ts";
import { Hono } from "hono";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { createHash } from "node:crypto";
import { projects, conversations, messages, projectSpecs } from "../../db/schema.ts";
import { ENTRY_TEMPLATES } from "../../src/lib/entry-templates.ts";
import { starterSource } from "../../src/lib/starter-source.ts";
import { body, notFound, ok, payment } from "../http.ts";
import { asUser } from "../db.ts";
import { type AuthUser, userOf } from "../auth.ts";
import { rateLimit } from "../ratelimit.ts";
import { entitlements } from "../billing/entitlements.ts";
import { slugify } from "../access.ts";
import { randomToken } from "../crypto.ts";
import { createCheckpoint, writeFile } from "../engine/files.ts";

export const starterRoutes = new Hono<{ Variables: { user: AuthUser } }>();
starterRoutes.post("/starters/:id/copy", rateLimit("starter-copy", 8, 60_000), async c => {
 const u=userOf(c);
 const template=ENTRY_TEMPLATES.find(t=>t.id===c.req.param("id"));
 if (!template) throw notFound("Starter");
 const social=template.id==="baraza";
 const techProfile=social?"static-supabase":"static-web";
 const input=await body(c,z.object({ copyId:z.string().uuid() }));
 const id=createHash("sha256").update(JSON.stringify(["starter",u.id,template.id,input.copyId])).digest("hex")
   .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-a$4-$5");
 const result=await asUser(u.id,async tx=>{
   await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${u.id}, 0))`);
   const [existing]=await tx.select({ id:projects.id }).from(projects).where(and(eq(projects.id,id),eq(projects.ownerId,u.id)));
   if (existing) return { project:existing, alreadyCopied:true };
   const ent=await entitlements(tx,u.id);
   const limit=ent.plan.maxProjects;
   const rows=await tx.execute(sql`select count(*)::int n from projects where owner_id=${u.id}`);
   if (limit!=null && Number((rows.rows??rows)[0].n)>=limit) throw payment(`Your package allows ${limit} projects. Remove a project or choose a larger package.`);
   const [project]=await tx.insert(projects).values({id,ownerId:u.id,name:template.name,slug:`${slugify(template.name)}-${randomToken(3)}`,
     description:template.idea,techProfile,projectType:template.type,status:"ready_for_review"}).returning({id:projects.id});
   const [chat]=await tx.insert(conversations).values({projectId:id}).returning();
   await tx.insert(messages).values({conversationId:chat.id,projectId:id,role:"assistant",content:social?"Baraza copied. Connect your Supabase development database and apply both migrations before signing in. Messages refresh periodically if Realtime is unavailable. Share user IDs privately to start a conversation.":`${template.name} is copied into this project. Open Preview to see the same layout, then describe what you want to change.`});
   await tx.insert(projectSpecs).values({projectId:id,version:1,brief:{idea:template.idea,entryTemplate:template.id},requirements:{...(social?{auth:{required:true},data:{persistenceRequired:true}}:{}),pages:[{name:"Home",path:"index.html"}]},architecture:{techProfile}});
   if (social) {
     for (const [path, content] of Object.entries(barazaFiles())) await writeFile(tx,id,path,content);
   } else await writeFile(tx,id,"index.html",starterSource(template.id));
   await createCheckpoint(tx,id,`Starter: ${template.name}`);
   return {project,alreadyCopied:false};
 });
 return ok(c,result,result.alreadyCopied?200:201);
});
