-- Seed subscription packages (exact prices from the product specification).
-- Monthly credit allowances and daily ceilings for paid packages are intentionally NULL:
-- they are defined by Super Admin in Plan Configuration and checkout stays disabled until set.
INSERT INTO "subscription_plans" ("id","name","price_tzs","initial_credits","monthly_credits","daily_cap","max_projects","max_concurrent_runs","max_sandbox_minutes","max_storage_mb","max_team_members","features","renewal_behavior","grace_days","is_active","sort") VALUES
 ('free','Free',0,10,NULL,NULL,3,1,0,10,1,'["ai_builder","preview","kikoa_hosting"]','rollover',0,true,0),
 ('starter','Starter',15000,0,NULL,NULL,10,1,10,100,1,'["ai_builder","preview","kikoa_hosting","database","testing","deployments","custom_domains"]','rollover',3,true,1),
 ('pro','Pro',50000,0,NULL,NULL,30,2,30,500,1,'["ai_builder","preview","kikoa_hosting","database","testing","deployments","custom_domains","advanced_integrations","github_sync","sandbox"]','rollover',3,true,2),
 ('business','Business',80000,0,NULL,NULL,60,3,60,1000,10,'["ai_builder","preview","kikoa_hosting","database","testing","deployments","custom_domains","advanced_integrations","github_sync","sandbox","teams"]','rollover',3,true,3),
 ('unlimited','Unlimited',150000,0,NULL,NULL,NULL,4,120,2000,25,'["ai_builder","preview","kikoa_hosting","database","testing","deployments","custom_domains","advanced_integrations","github_sync","sandbox","teams","priority"]','rollover',3,true,4)
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kikoa_uid() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('kikoa.user_id', true), '')
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kikoa_is_system() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('kikoa.system', true), '') = 'on'
$$;
--> statement-breakpoint
-- Organization ids the current user belongs to. organization_members rows are only visible
-- to their own user (see policy below), so this needs no elevated rights and cannot recurse.
CREATE OR REPLACE FUNCTION kikoa_member_org_ids() RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(org_id), '{}') FROM organization_members WHERE user_id = nullif(current_setting('kikoa.user_id', true), '')
$$;
--> statement-breakpoint
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "audit_logs_system" ON "audit_logs" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
ALTER TABLE "system_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "system_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "system_settings_system" ON "system_settings" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
ALTER TABLE "webhook_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "webhook_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "webhook_events_system" ON "webhook_events" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "subscriptions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "subscriptions_system" ON "subscriptions" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
CREATE POLICY "subscriptions_owner_read" ON "subscriptions" FOR SELECT USING (user_id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "payments_system" ON "payments" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
CREATE POLICY "payments_owner_read" ON "payments" FOR SELECT USING (user_id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "coin_accounts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "coin_accounts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "coin_accounts_system" ON "coin_accounts" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
CREATE POLICY "coin_accounts_owner_read" ON "coin_accounts" FOR SELECT USING (user_id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "coin_transactions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "coin_transactions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "coin_transactions_system" ON "coin_transactions" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
CREATE POLICY "coin_transactions_owner_read" ON "coin_transactions" FOR SELECT USING (user_id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "usage_ledger" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "usage_ledger" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "usage_ledger_system" ON "usage_ledger" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
CREATE POLICY "usage_ledger_owner_read" ON "usage_ledger" FOR SELECT USING (user_id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "subscription_plans" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "subscription_plans" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "plans_system" ON "subscription_plans" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
CREATE POLICY "plans_public_read" ON "subscription_plans" FOR SELECT USING (true);
--> statement-breakpoint
ALTER TABLE "profiles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "profiles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "profiles_access" ON "profiles" FOR ALL USING (kikoa_is_system() OR id = kikoa_uid()) WITH CHECK (kikoa_is_system() OR id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "organizations_access" ON "organizations" FOR ALL USING (kikoa_is_system() OR owner_id = kikoa_uid() OR id = ANY(kikoa_member_org_ids())) WITH CHECK (kikoa_is_system() OR owner_id = kikoa_uid() OR id = ANY(kikoa_member_org_ids()));
--> statement-breakpoint
ALTER TABLE "organization_members" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "organization_members" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "org_members_access" ON "organization_members" FOR SELECT USING (kikoa_is_system() OR user_id = kikoa_uid());
--> statement-breakpoint
CREATE POLICY "org_members_system_write" ON "organization_members" FOR ALL USING (kikoa_is_system()) WITH CHECK (kikoa_is_system());
--> statement-breakpoint
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "projects_access" ON "projects" FOR ALL USING (kikoa_is_system() OR owner_id = kikoa_uid() OR org_id = ANY(kikoa_member_org_ids())) WITH CHECK (kikoa_is_system() OR owner_id = kikoa_uid() OR org_id = ANY(kikoa_member_org_ids()));
--> statement-breakpoint
ALTER TABLE "project_specs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "project_specs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "project_specs_access" ON "project_specs" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "project_specs".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "project_specs".project_id));
--> statement-breakpoint
ALTER TABLE "project_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "project_versions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "project_versions_access" ON "project_versions" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "project_versions".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "project_versions".project_id));
--> statement-breakpoint
ALTER TABLE "project_files" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "project_files" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "project_files_access" ON "project_files" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "project_files".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "project_files".project_id));
--> statement-breakpoint
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "conversations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "conversations_access" ON "conversations" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "conversations".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "conversations".project_id));
--> statement-breakpoint
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "messages" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "messages_access" ON "messages" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "messages".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "messages".project_id));
--> statement-breakpoint
ALTER TABLE "tasks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tasks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tasks_access" ON "tasks" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "tasks".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "tasks".project_id));
--> statement-breakpoint
ALTER TABLE "databases" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "databases" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "databases_access" ON "databases" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "databases".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "databases".project_id));
--> statement-breakpoint
ALTER TABLE "deployments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "deployments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "deployments_access" ON "deployments" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "deployments".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "deployments".project_id));
--> statement-breakpoint
ALTER TABLE "build_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "build_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "build_runs_access" ON "build_runs" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "build_runs".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "build_runs".project_id));
--> statement-breakpoint
ALTER TABLE "test_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "test_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "test_runs_access" ON "test_runs" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "test_runs".project_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "test_runs".project_id));
--> statement-breakpoint
ALTER TABLE "database_migrations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "database_migrations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "database_migrations_access" ON "database_migrations" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "databases" d WHERE d.id = "database_migrations".database_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "databases" d WHERE d.id = "database_migrations".database_id));
--> statement-breakpoint
ALTER TABLE "job_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "job_runs_access" ON "job_runs" FOR ALL USING (kikoa_is_system() OR user_id = kikoa_uid() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "job_runs".project_id)) WITH CHECK (kikoa_is_system() OR user_id = kikoa_uid() OR EXISTS (SELECT 1 FROM "projects" p WHERE p.id = "job_runs".project_id));
--> statement-breakpoint
ALTER TABLE "agent_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "agent_runs_access" ON "agent_runs" FOR ALL USING (kikoa_is_system() OR user_id = kikoa_uid()) WITH CHECK (kikoa_is_system() OR user_id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "approvals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "approvals" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "approvals_access" ON "approvals" FOR ALL USING (kikoa_is_system() OR user_id = kikoa_uid()) WITH CHECK (kikoa_is_system() OR user_id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "domains" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "domains" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "domains_access" ON "domains" FOR ALL USING (kikoa_is_system() OR owner_id = kikoa_uid()) WITH CHECK (kikoa_is_system() OR owner_id = kikoa_uid());
--> statement-breakpoint
ALTER TABLE "dns_records" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "dns_records" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "dns_records_access" ON "dns_records" FOR ALL USING (kikoa_is_system() OR EXISTS (SELECT 1 FROM "domains" d WHERE d.id = "dns_records".domain_id)) WITH CHECK (kikoa_is_system() OR EXISTS (SELECT 1 FROM "domains" d WHERE d.id = "dns_records".domain_id));
--> statement-breakpoint
ALTER TABLE "integrations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "integrations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "integrations_access" ON "integrations" FOR ALL USING (kikoa_is_system() OR (scope = 'user' AND owner_id = kikoa_uid())) WITH CHECK (kikoa_is_system() OR (scope = 'user' AND owner_id = kikoa_uid()));
--> statement-breakpoint
-- Append-only ledger: forbid UPDATE/DELETE on coin_transactions even for the system context.
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kikoa_forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'coin_transactions is append-only'; END $$;
--> statement-breakpoint
CREATE TRIGGER coin_transactions_append_only BEFORE UPDATE OR DELETE ON "coin_transactions" FOR EACH ROW EXECUTE FUNCTION kikoa_forbid_mutation();
